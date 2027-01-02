// Scene graph as plain serializable data:
//   scene = { nodes: { [id]: node }, roots: [id, ...], nextId: number,
//             materials: { [id]: material }, nextMaterialId: number }
//   object node = { id, kind:'object', name, color, materialId, mesh,
//                   meshId, position, rotationDeg, maskFor, intersectFor,
//                   locked, visibility,
//                   visible, primitive? } — meshId names the shared
//                   mesh data (scene.meshes library): nodes with the
//                   same meshId are instances of one another and
//                   share mesh + face materials + default material +
//                   primitive params, while transform/name/visibility/
//                   maskFor/intersectFor stay per-node. primitive holds
//                   parametric segment
//                   counts for Plane/Circle while the mesh is still
//                   the untouched generated grid/disc; any vertex/
//                   element edit clears it (plain mesh from then on)
// Materials (src/model/materials.js) are a scene library; an object's
// materialId is its default, mesh.faceMaterials holds per-face
// overrides (null = default), and `color` mirrors the default
// material's colour for the outliner/legacy fallback.
// maskFor is null, or the id of the object/group this node masks:
// in Rendered panes the target renders as target-minus-this-volume
// and the mask itself is not drawn (see src/model/csg.js).
// intersectFor is the anti-mask: the target renders as only the
// part INSIDE this volume (boolean intersection), and this node
// likewise is not drawn in Rendered panes. A node is a mask or
// an Intersection volume, never both (setting one clears the other).
//   group  node = { id, kind:'group',  name, children:[id,...], position,
//                   rotationDeg, maskFor, intersectFor, locked, visibility,
//                   visible } — a group modifier's volume is the
//                   union of its descendant objects
//   figure node = { id, kind:'figure', name, variant:'adult'|'child',
//                   height, position (ground point between the feet),
//                   rotationDeg, locked, visibility, visible } — a
//                   billboard human scale sprite (figure.js)
//   reference node = { id, kind:'reference', name, position, rotationDeg,
//                      width, aspect, image (data URL), opacity, depth,
//                      side, showInPerspective, locked, visibility,
//                      visible, flipH, flipV, bakedPosition,
//                      bakedRotationDeg } — a flat image plane; the
//                      baked pair is the quad's offset/orientation
//                      inside the node (Apply Transforms)
// visibility is the tri-state eye ('on'|'ghost'|'off', see
// visibility.js); visible is its synced boolean mirror. locked
// (locking.js) bars selection; a locked group locks its subtree
// effectively, own flags preserved underneath.
// (see src/model/reference.js); height is width / aspect, derived.
// A node's position/rotationDeg are local to its parent group (or world at
// the root). All functions are pure-ish: they mutate the scene passed in
// (the app snapshots via serialize() for undo) and return useful values.

import {
  compose, multiply, invert, decompose, identity,
  transformPoint, transformDirection,
} from './mat4.js';
import {
  createBoxMesh, createSphereMesh, createCylinderMesh,
  createPlaneMesh, createCircleMesh, cloneMesh, edgesOf,
  signedVolume, flipMeshFaces, planRecalculateOutside, triangulateFace,
} from './mesh-data.js';
import {
  REFERENCE_DEFAULTS, REFERENCE_VIEWS, aspectFromDataUrl,
  normalizeReference, referenceCorners,
  referencePlaneMatrix, referenceRotationForView,
} from './reference.js';
import {
  subtractMeshes, intersectMeshes, unionMeshes, meshFromTriangles,
} from './csg.js';
import {
  cleaveFace, cleaveFaceBetween, weldMesh, WELD_EPSILON, cleanupMesh,
} from './operations.js';
import { clipMeshByPlane, halfSpaceBoxMesh } from './cleave.js';
import {
  ensureMaterialForColor, ensureSceneMaterials, normalizeMaterial,
} from './materials.js';
import {
  effectiveVisibility, normalizeNodeVisibility, normalizeVisibility,
} from './visibility.js';
import { nextDuplicateName } from './naming.js';
import {
  cloneFaceTexture, faceTexturesEqual, normalizeFaceTextures,
} from './textures.js';
import { planWallIn } from './wall-in.js';
import {
  FIGURE_DEFAULT_HEIGHTS, figureVariant, figureWidth, normalizeFigure,
} from './figure.js';


const PALETTE = ['#4f8ff7', '#f78c4f', '#57c785', '#c757a8', '#f7d154', '#54c8d8', '#9a7ff2', '#f26464'];

export const createScene = () => ({
  nodes: {}, roots: [], nextId: 1, materials: {}, nextMaterialId: 1,
  meshes: {}, nextMeshId: 1, nextLinkedGroupId: 1, nextLinkKey: 1,
});

const allocId = (scene) => `n${scene.nextId++}`; // eslint-disable-line no-plusplus

// --- Instances (linked duplicates) -------------------------------------------
// Object nodes sharing a meshId are instances: one mesh object (the
// same reference on every node, mirrored in scene.meshes[meshId]),
// one default material/colour, one primitive param set. Editing
// geometry/materials through any instance therefore edits all of
// them; transform, name, visibility and mask assignment are the
// node's own. Operations that would make one instance's geometry
// diverge from its siblings — object cleave, Merge & Weld and
// Boolean Union (kept object), mask bake (target), Apply
// Transforms — make that node single-user first (deep copy,
// documented in README/TO-DO), so an
// instance edit never silently rewrites a sibling's placement.

const MESH_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const allocMeshId = (scene) => {
  if (!scene.meshes || typeof scene.meshes !== 'object') scene.meshes = {};
  if (!Number.isInteger(scene.nextMeshId) || scene.nextMeshId < 1) {
    scene.nextMeshId = 1;
  }
  let id = `mesh-${scene.nextMeshId++}`; // eslint-disable-line no-plusplus
  while (scene.meshes[id]) id = `mesh-${scene.nextMeshId++}`; // eslint-disable-line no-plusplus
  return id;
};

const sharedDataOf = (node) => ({
  mesh: node.mesh,
  materialId: node.materialId ?? null,
  color: node.color,
  primitive: node.primitive ? { ...node.primitive } : null,
});

const applySharedData = (node, data) => {
  node.mesh = data.mesh;
  node.materialId = data.materialId;
  node.color = data.color;
  if (data.primitive) node.primitive = { ...data.primitive };
  else delete node.primitive;
};

// Snapshot of every object's shared-data identity, taken before a
// mutation so syncSharedMeshes can tell which instance an edit
// landed on when the edit replaced (rather than mutated) the mesh
// or changed the default material / segment params.
export const captureSharedMeshState = (scene) => new Map(
  Object.values(scene.nodes ?? {})
    .filter((node) => node.kind === 'object')
    .map((node) => [node.id, {
      meshId: node.meshId ?? null,
      mesh: node.mesh,
      materialId: node.materialId ?? null,
      color: node.color,
      primitive: node.primitive ? JSON.stringify(node.primitive) : null,
    }]),
);

const sharedDataChanged = (node, before) => !before
  || before.meshId !== (node.meshId ?? null)
  || before.mesh !== node.mesh
  || before.materialId !== (node.materialId ?? null)
  || before.color !== node.color
  || before.primitive !== (node.primitive
    ? JSON.stringify(node.primitive) : null);

// Reconcile instance sharing after any mutation/import: assign a
// meshId to objects that lack a usable one (legacy scenes: every
// object its own mesh), then per meshId pick the canonical shared
// data — the preferred node, else the first node whose shared
// data changed since `before`, else the library entry, else the
// first node — and mirror it onto every instance + the library.
// Library entries no node references are pruned.
export const syncSharedMeshes = (scene, before = null, preferredId = null) => {
  if (!scene.meshes || typeof scene.meshes !== 'object') scene.meshes = {};
  const groups = new Map(); // meshId -> [nodes]
  for (const node of Object.values(scene.nodes ?? {})) {
    if (node.kind !== 'object') continue;
    if (typeof node.meshId !== 'string' || !MESH_ID_PATTERN.test(node.meshId)) {
      node.meshId = allocMeshId(scene);
    }
    const match = /^mesh-(\d+)$/.exec(node.meshId);
    if (match) {
      scene.nextMeshId = Math.max(
        scene.nextMeshId ?? 1, Number(match[1]) + 1,
      );
    }
    if (!groups.has(node.meshId)) groups.set(node.meshId, []);
    groups.get(node.meshId).push(node);
  }
  for (const [meshId, nodes] of groups) {
    const preferred = nodes.find((node) => node.id === preferredId);
    const changed = before
      ? nodes.find((node) => sharedDataChanged(node, before.get(node.id)))
      : null;
    const library = scene.meshes[meshId];
    // A node whose shared data no longer matches the library is
    // the one an edit landed on (mesh replaced, material/params
    // changed) even when no before-snapshot was captured.
    const diverged = library?.mesh
      ? nodes.find((node) => node.mesh !== library.mesh
        || (node.materialId ?? null) !== (library.materialId ?? null)
        || node.color !== library.color
        || (node.primitive ? JSON.stringify(node.primitive) : null)
          !== (library.primitive
            ? JSON.stringify(library.primitive) : null))
      : null;
    const canonical = preferred ?? changed ?? diverged
      ?? (library?.mesh ? null : nodes[0]);
    const data = canonical ? sharedDataOf(canonical) : {
      mesh: library.mesh,
      materialId: library.materialId ?? null,
      color: library.color,
      primitive: library.primitive ? { ...library.primitive } : null,
    };
    for (const node of nodes) applySharedData(node, data);
    scene.meshes[meshId] = { id: meshId, ...data };
  }
  for (const meshId of Object.keys(scene.meshes)) {
    if (!groups.has(meshId)) delete scene.meshes[meshId];
  }
  return scene;
};

// Instance siblings of a node (itself included), or [] for
// non-objects. Counts > 1 mean the node is an instance.
export const instanceIds = (scene, id) => {
  const node = scene.nodes[id];
  if (node?.kind !== 'object' || !node.meshId) return [];
  return Object.values(scene.nodes)
    .filter((other) => other.kind === 'object'
      && other.meshId === node.meshId)
    .map((other) => other.id);
};

export const instanceCount = (scene, id) => instanceIds(scene, id).length;

export const isInstance = (scene, id) => instanceCount(scene, id) > 1;

// Break one object (or every shared descendant object of a group)
// out of its instance set: deep-copied mesh under a fresh meshId,
// appearance unchanged. Returns the ids made single-user.
export const makeSingleUser = (scene, id) => {
  const node = scene.nodes[id];
  if (!node) return [];
  // Linked group copy (or a node inside one, or a group holding
  // one): unlink the whole copy — structure and meshes alike.
  const linkedRoots = new Set();
  const containing = linkedRootOf(scene, id);
  if (containing) linkedRoots.add(containing);
  for (const childId of descendantsOf(scene, id)) {
    if (isLinkedGroupRoot(scene, childId)) linkedRoots.add(childId);
  }
  const made = [];
  for (const rootId of linkedRoots) {
    unlinkLinkedGroupCopy(scene, rootId);
    made.push(rootId);
  }
  const objectIds = node.kind === 'object'
    ? [id]
    : descendantsOf(scene, id)
      .filter((childId) => scene.nodes[childId]?.kind === 'object');
  for (const objectId of objectIds) {
    if (!isInstance(scene, objectId)) continue;
    const object = scene.nodes[objectId];
    object.meshId = allocMeshId(scene);
    object.mesh = cloneMesh(object.mesh);
    if (object.primitive) object.primitive = { ...object.primitive };
    made.push(objectId);
  }
  if (made.length) syncSharedMeshes(scene);
  return made;
};

const addPrimitive = (scene, {
  name, mesh, position = [0, 1, 0], primitive = null,
}) => {
  const id = allocId(scene);
  const count = Object.values(scene.nodes).filter((n) => n.kind === 'object').length;
  ensureSceneMaterials(scene);
  const color = PALETTE[count % PALETTE.length];
  const meshId = allocMeshId(scene);
  const materialId = ensureMaterialForColor(scene, color);
  scene.meshes[meshId] = {
    id: meshId, mesh, materialId, color,
    primitive: primitive ? { ...primitive } : null,
  };
  scene.nodes[id] = {
    id,
    kind: 'object',
    name,
    color,
    materialId,
    mesh,
    meshId,
    position: [...position],
    rotationDeg: [0, 0, 0],
    maskFor: null,
    intersectFor: null,
    locked: false,
    visibility: 'on',
    visible: true,
    ...(primitive ? { primitive: { ...primitive } } : {}),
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

// --- Parametric Plane / Circle -------------------------------------------------
// Segment counts live on the node (`primitive`) while the mesh is
// exactly the generated grid/disc (up to axis scaling/translation
// of the local bounds, so Dimensions/Scale edits keep it
// parametric and segment changes preserve the current size).
// Pulling a vertex, splitting/extruding a face, flipping, baking
// a rotation into the vertices, … makes the mesh no longer match
// the generator: clearStalePrimitiveParams drops the params and
// the object is a plain mesh from then on.

export const PLANE_SEGMENTS_MAX = 64;
export const CIRCLE_SEGMENTS_MAX = 64;

const clampSegments = (value, min, max, fallback) => {
  const rounded = Math.round(Number(value));
  return Number.isFinite(rounded)
    ? Math.min(max, Math.max(min, rounded)) : fallback;
};

// Normalized params, or null for anything that is not a
// plane/circle param set (imported junk drops to a plain mesh).
export const normalizePrimitiveParams = (params) => {
  if (params?.type === 'plane') {
    return {
      type: 'plane',
      widthSegments: clampSegments(
        params.widthSegments, 1, PLANE_SEGMENTS_MAX, 1),
      depthSegments: clampSegments(
        params.depthSegments, 1, PLANE_SEGMENTS_MAX, 1),
    };
  }
  if (params?.type === 'circle') {
    return {
      type: 'circle',
      segments: clampSegments(params.segments, 3, CIRCLE_SEGMENTS_MAX, 24),
    };
  }
  return null;
};

const meshBounds = (mesh) => {
  if (!mesh?.vertices?.length) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const vertex of mesh.vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis], vertex[axis]);
      max[axis] = Math.max(max[axis], vertex[axis]);
    }
  }
  return { min, max };
};

// The mesh the generator would produce for these params fitted
// into the given local bounds (XZ extents + constant Y), so a
// segment change keeps the size Dimensions/Scale set.
const primitiveMeshInBounds = (params, bounds, mesh) => {
  const width = bounds.max[0] - bounds.min[0];
  const depth = bounds.max[2] - bounds.min[2];
  if (!(width > 0) || !(depth > 0)) return null;
  if (params.type === 'circle') {
    // Anchor on the centre vertex + per-axis radii, not the
    // bbox: an odd segment count has asymmetric bounds (no
    // vertex opposite the theta=0 point), so bbox-fitting would
    // shift the disc and break the intact check.
    const centre = mesh?.vertices?.[0];
    if (!centre) return null;
    // Radii from the ring equations x = rx*sin(theta),
    // z = rz*cos(theta) (theta from the current segment
    // count): max-extent alone under-reads when no vertex sits
    // at an axis extreme (e.g. 3 segments).
    const ringCount = mesh.vertices.length - 1;
    let radiusX = 0;
    let radiusZ = 0;
    for (let seg = 0; seg < ringCount; seg += 1) {
      const theta = (seg / ringCount) * Math.PI * 2;
      const vertex = mesh.vertices[seg + 1];
      if (Math.abs(Math.sin(theta)) > 0.1) {
        radiusX = Math.max(radiusX,
          Math.abs((vertex[0] - centre[0]) / Math.sin(theta)));
      }
      if (Math.abs(Math.cos(theta)) > 0.1) {
        radiusZ = Math.max(radiusZ,
          Math.abs((vertex[2] - centre[2]) / Math.cos(theta)));
      }
    }
    if (!(radiusX > 0) || !(radiusZ > 0)) return null;
    const generated = createCircleMesh(1, params.segments);
    generated.vertices = generated.vertices.map(([x, , z]) => [
      centre[0] + x * radiusX, centre[1], centre[2] + z * radiusZ,
    ]);
    return generated;
  }
  const generated = createPlaneMesh(
    width, depth, params.widthSegments, params.depthSegments);
  const centreX = (bounds.min[0] + bounds.max[0]) / 2;
  const centreZ = (bounds.min[2] + bounds.max[2]) / 2;
  const y = bounds.min[1];
  generated.vertices = generated.vertices.map(([x, , z]) => [
    centreX + x, y, centreZ + z,
  ]);
  return generated;
};

// True while the node's mesh is still the untouched generated
// grid/disc for its params (within float tolerance, fitted to
// its own bounds — so axis scaling alone keeps it parametric).
export const isParametricPrimitiveIntact = (node) => {
  const params = normalizePrimitiveParams(node?.primitive);
  if (!params || node.kind !== 'object' || !node.mesh) return false;
  const bounds = meshBounds(node.mesh);
  if (!bounds || bounds.max[1] - bounds.min[1] > 1e-9) return false;
  const expected = primitiveMeshInBounds(params, bounds, node.mesh);
  if (!expected) return false;
  const { vertices, faces } = node.mesh;
  if (vertices.length !== expected.vertices.length
    || faces.length !== expected.faces.length) return false;
  const tolerance = 1e-6 * Math.max(
    1, bounds.max[0] - bounds.min[0], bounds.max[2] - bounds.min[2],
  );
  const verticesMatch = vertices.every((vertex, index) => (
    vertex.every((component, axis) => (
      Math.abs(component - expected.vertices[index][axis]) <= tolerance
    ))
  ));
  const facesMatch = faces.every((face, index) => (
    face.length === expected.faces[index].length
    && face.every((vi, i) => vi === expected.faces[index][i])
  ));
  return verticesMatch && facesMatch;
};

// Drop params from every object whose mesh no longer matches its
// generator. Returns the cleared nodes ({ id, name, type }) so
// the store can report it; the meshes themselves are untouched.
export const clearStalePrimitiveParams = (scene) => {
  const cleared = [];
  const seenMeshIds = new Set();
  for (const node of Object.values(scene.nodes)) {
    if (node.kind !== 'object' || !node.primitive) continue;
    // Instances share params: judge (and report) once per mesh,
    // then clear/normalize every sibling together.
    if (node.meshId && seenMeshIds.has(node.meshId)) continue;
    if (node.meshId) seenMeshIds.add(node.meshId);
    const params = normalizePrimitiveParams(node.primitive);
    const siblings = node.meshId ? instanceIds(scene, node.id)
      .map((id) => scene.nodes[id]) : [node];
    if (params && isParametricPrimitiveIntact(node)) {
      siblings.forEach((sibling) => { sibling.primitive = { ...params }; });
      continue;
    }
    cleared.push({ id: node.id, name: node.name, type: params?.type ?? null });
    siblings.forEach((sibling) => { delete sibling.primitive; });
  }
  if (cleared.length) syncSharedMeshes(scene);
  return cleared;
};

// Regenerate a parametric plane/circle with patched segment
// counts, preserving its current local bounds (size + centre +
// height) and a uniform per-face material override. Returns the
// new params, or null when the node is not parametric or the
// counts did not change.
export const regeneratePrimitive = (scene, id, patch) => {
  const node = scene.nodes[id];
  const current = normalizePrimitiveParams(node?.primitive);
  if (!current || !isParametricPrimitiveIntact(node)) return null;
  const next = normalizePrimitiveParams({ ...current, ...patch });
  if (!next || JSON.stringify(next) === JSON.stringify(current)) return null;
  const bounds = meshBounds(node.mesh);
  const mesh = primitiveMeshInBounds(next, bounds, node.mesh);
  if (!mesh) return null;
  const overrides = new Set(node.mesh.faceMaterials ?? []);
  if (overrides.size === 1) {
    const [only] = overrides;
    mesh.faceMaterials = mesh.faces.map(() => only);
  }
  const transforms = normalizeFaceTextures(node.mesh);
  if (transforms.length
    && transforms.every((t) => faceTexturesEqual(t, transforms[0]))) {
    mesh.faceTextures = mesh.faces.map(
      () => cloneFaceTexture(transforms[0]),
    );
  }
  node.mesh = mesh;
  node.primitive = next;
  // Segment change on one instance regenerates every instance.
  syncSharedMeshes(scene, null, id);
  return next;
};

// "Plane 1", "Plane 2", … — first free number, so names stay
// unique even after deletions (unlike the count-based naming
// above, which can repeat a surviving name).
const uniquePrimitiveName = (scene, prefix) => {
  const taken = new Set(Object.values(scene.nodes).map((n) => n.name));
  let number = 1;
  while (taken.has(`${prefix} ${number}`)) number += 1;
  return `${prefix} ${number}`;
};

// Ground plane on XZ at y = 0 (position is the centre), 2x2 m,
// one quad by default; segment counts are parametric (above).
export const addPlane = (scene, {
  name, position = [0, 0, 0], width = 2, depth = 2,
  widthSegments = 1, depthSegments = 1,
} = {}) => {
  const primitive = normalizePrimitiveParams({
    type: 'plane', widthSegments, depthSegments,
  });
  return addPrimitive(scene, {
    name: name ?? uniquePrimitiveName(scene, 'Plane'),
    mesh: createPlaneMesh(
      width, depth, primitive.widthSegments, primitive.depthSegments),
    position,
    primitive,
  });
};

// Flat disc on XZ at y = 0, radius 1 m, 24 segments by default;
// the segment count is parametric (above).
export const addCircle = (scene, {
  name, position = [0, 0, 0], radius = 1, segments = 24,
} = {}) => {
  const primitive = normalizePrimitiveParams({ type: 'circle', segments });
  return addPrimitive(scene, {
    name: name ?? uniquePrimitiveName(scene, 'Circle'),
    mesh: createCircleMesh(radius, primitive.segments),
    position,
    primitive,
  });
};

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

// Add a human scale figure (figure.js): billboard silhouette
// standing on its position (the ground point between the feet).
// Adult defaults to 5'11", child to 4'8"; height is editable in
// the inspector afterwards.
export const addFigure = (scene, {
  name, variant = 'adult', height, position = [0, 0, 0],
} = {}) => {
  const id = allocId(scene);
  const kind = figureVariant({ variant });
  const label = kind === 'child' ? 'Child' : 'Adult';
  scene.nodes[id] = normalizeFigure({
    id,
    kind: 'figure',
    name: name ?? uniquePrimitiveName(scene, label),
    variant: kind,
    height: height ?? FIGURE_DEFAULT_HEIGHTS[kind],
    position: [...position],
    rotationDeg: [0, 0, 0],
    locked: false,
    visibility: 'on',
    visible: true,
  });
  scene.roots.push(id);
  return id;
};

export const parentOf = (scene, id) => Object.values(scene.nodes)
  .find((node) => node.kind === 'group'
    && Array.isArray(node.children) && node.children.includes(id))?.id ?? null;

// Hierarchy invariant: every root/child id exists, every node is
// reachable exactly once (one parent, or the root list), there are
// no cycles, mask targets exist, and nextId cannot reuse a live id.
// Corruption here (e.g. an older ungroup splicing roots at index -1)
// once persisted through autosave and made refresh restore fail or
// silently lose nodes, so repair is explicit and reported rather
// than silent. A group that only becomes empty because repair
// dropped all its (missing/duplicate/cyclic) children is pruned;
// a genuinely empty group (children: []) is kept.
const emptyHierarchyReport = () => ({
  missingRoots: [],
  missingChildren: [],
  duplicateClaims: [],
  cycles: [],
  orphansRecovered: [],
  emptyGroupsRemoved: [],
  danglingMasksCleared: [],
  danglingIntersectionsCleared: [],
  nextIdAdvanced: false,
});

export const hierarchyRepairSummary = (report) => {
  if (!report) return null;
  const parts = [];
  const add = (count, label) => { if (count) parts.push(`${count} ${label}`); };
  add(report.missingRoots.length, 'missing root(s) dropped');
  add(report.missingChildren.length,
    `missing child reference(s) dropped (${report.missingChildren
      .map(({ parent, child }) => `${parent}→${child}`).join(', ')})`);
  add(report.duplicateClaims.length, 'duplicate parent claim(s) dropped');
  add(report.cycles.length, 'cycle reference(s) dropped');
  add(report.orphansRecovered.length,
    `orphan(s) recovered to roots (${report.orphansRecovered.join(', ')})`);
  add(report.emptyGroupsRemoved.length,
    `repair-emptied group(s) removed (${report.emptyGroupsRemoved.join(', ')})`);
  add(report.danglingMasksCleared.length, 'dangling mask target(s) cleared');
  add(report.danglingIntersectionsCleared.length,
    'dangling Intersection target(s) cleared');
  if (report.nextIdAdvanced) parts.push('nextId advanced past live ids');
  return parts.length ? parts.join('; ') : null;
};

export const validateSceneHierarchy = (scene) => {
  const issues = [];
  const nodes = scene?.nodes ?? {};
  const claims = new Map();
  const claim = (id, parent, stack) => {
    if (!nodes[id]) {
      issues.push(parent ? `missing child ${parent}→${id}` : `missing root ${id}`);
      return;
    }
    if (stack.includes(id)) { issues.push(`cycle through ${id}`); return; }
    if (claims.has(id)) {
      issues.push(`node ${id} claimed by ${claims.get(id) ?? 'roots'} and ${parent ?? 'roots'}`);
      return;
    }
    claims.set(id, parent);
    const node = nodes[id];
    if (node.kind === 'group') {
      if (!Array.isArray(node.children)) issues.push(`group ${id} has no children array`);
      else node.children.forEach((child) => claim(child, id, [...stack, id]));
    }
    if (node.kind !== 'reference' && node.kind !== 'figure' && node.maskFor
      && (!nodes[node.maskFor] || node.maskFor === id
        || ['reference', 'figure'].includes(nodes[node.maskFor].kind)
        || descendantsOf({ nodes }, id).includes(node.maskFor))) {
      issues.push(`dangling mask target ${id}→${node.maskFor}`);
    }
    if (node.kind !== 'reference' && node.kind !== 'figure' && node.intersectFor
      && (!nodes[node.intersectFor] || node.intersectFor === id
        || ['reference', 'figure'].includes(nodes[node.intersectFor].kind)
        || descendantsOf({ nodes }, id).includes(node.intersectFor))) {
      issues.push(`dangling Intersection target ${id}→${node.intersectFor}`);
    }
  };
  if (!Array.isArray(scene?.roots)) issues.push('roots is not an array');
  else scene.roots.forEach((id) => claim(id, null, []));
  for (const id of Object.keys(nodes)) {
    if (!claims.has(id)) issues.push(`orphan node ${id} is unreachable`);
    const match = /^n(\d+)$/.exec(id);
    if (match && (!Number.isInteger(scene.nextId)
      || scene.nextId <= Number(match[1]))) {
      issues.push(`nextId ${scene.nextId} would reuse live id ${id}`);
    }
  }
  return issues;
};

export const repairSceneHierarchy = (scene) => {
  const report = emptyHierarchyReport();
  if (!scene || typeof scene !== 'object') return report;
  if (!scene.nodes || typeof scene.nodes !== 'object') scene.nodes = {};
  const nodes = scene.nodes;
  const claimed = new Set();
  const claim = (id, parent, stack) => {
    if (!nodes[id]) {
      if (parent) report.missingChildren.push({ parent, child: id });
      else report.missingRoots.push(id);
      return false;
    }
    if (stack.includes(id)) {
      report.cycles.push({ parent, child: id });
      return false;
    }
    if (claimed.has(id)) {
      report.duplicateClaims.push({ parent, child: id });
      return false;
    }
    claimed.add(id);
    const node = nodes[id];
    if (node.kind === 'group') {
      const original = Array.isArray(node.children) ? node.children : [];
      node.children = original.filter((child) => claim(child, id, [...stack, id]));
      if (original.length && !node.children.length) {
        report.emptyGroupsRemoved.push(id);
        delete nodes[id];
        return false;
      }
    }
    return true;
  };
  scene.roots = (Array.isArray(scene.roots) ? scene.roots : [])
    .filter((id) => claim(id, null, []));
  // Orphans: claim groups before loose nodes, so a group whose
  // root entry was lost recovers with its children instead of its
  // children being claimed first and the group pruned as emptied.
  const orphanIds = Object.keys(nodes).sort((a, b) => (
    descendantsOf(scene, b).length - descendantsOf(scene, a).length
  ));
  for (const id of orphanIds) {
    if (nodes[id] && !claimed.has(id) && claim(id, null, [])) {
      scene.roots.push(id);
      report.orphansRecovered.push(id);
    }
  }
  for (const node of Object.values(nodes)) {
    if (node.kind === 'reference' || node.kind === 'figure') continue;
    // A modifier (object or group) cannot target itself, a
    // reference plane, a missing node, or its own descendant
    // (the target would be part of its own volume).
    const invalidTarget = (targetId) => !nodes[targetId]
      || targetId === node.id
      || ['reference', 'figure'].includes(nodes[targetId].kind)
      || descendantsOf(scene, node.id).includes(targetId);
    if (node.maskFor && invalidTarget(node.maskFor)) {
      report.danglingMasksCleared.push(node.id);
      node.maskFor = null;
    }
    if (node.intersectFor && invalidTarget(node.intersectFor)) {
      report.danglingIntersectionsCleared.push(node.id);
      node.intersectFor = null;
    }
    // Never both: a hand-edited scene claiming both keeps the mask.
    if (node.maskFor && node.intersectFor) node.intersectFor = null;
  }
  const beforeNextId = scene.nextId;
  if (!Number.isInteger(scene.nextId) || scene.nextId < 1) scene.nextId = 1;
  for (const id of Object.keys(nodes)) {
    const match = /^n(\d+)$/.exec(id);
    if (match) scene.nextId = Math.max(scene.nextId, Number(match[1]) + 1);
  }
  report.nextIdAdvanced = scene.nextId !== beforeNextId;
  return report;
};

// Remove every claim on a node (root list + all groups). Deleting
// through only the first parent found left dangling references in
// any second group claiming the same node.
const detachNode = (scene, id) => {
  scene.roots = (scene.roots ?? []).filter((root) => root !== id);
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'group' && Array.isArray(node.children)) {
      node.children = node.children.filter((child) => child !== id);
    }
  }
};

// All descendant ids of a node (not including itself). The visited
// set keeps a corrupt cyclic hierarchy (hand-edited import) from
// recursing forever; deserializeScene also normalizes cycles away.
export const descendantsOf = (scene, id, visited = new Set([id])) => {
  const node = scene.nodes[id];
  if (!node || node.kind !== 'group' || !Array.isArray(node.children)) return [];
  const out = [];
  for (const child of node.children) {
    if (!scene.nodes[child] || visited.has(child)) continue;
    visited.add(child);
    out.push(child, ...descendantsOf(scene, child, visited));
  }
  return out;
};

// Selection ids with duplicates, stale ids and descendants of other
// selected nodes removed (an ancestor already covers its subtree,
// so keeping both would double-transform/delete/count it).
export const normalizeNodeSelection = (scene, ids) => {
  const unique = [...new Set(ids ?? [])].filter((id) => scene.nodes[id]);
  return unique.filter((id) => !unique.some(
    (other) => other !== id && descendantsOf(scene, other).includes(id),
  ));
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
  const visited = new Set();
  const visit = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = scene.nodes[id];
    if (!node) return;
    if (node.kind === 'object') {
      // Ghost/Off objects pass viewport clicks through, so their
      // vertex dots are neither drawn nor grabbable either.
      if (effectiveVisibility(scene, id) === 'on' && !ids.includes(id)) {
        ids.push(id);
      }
    } else if (node.kind === 'group') {
      (node.children ?? []).forEach(visit);
    }
  };
  selected.forEach(visit);
  return ids;
};


// --- Masks and Intersections --------------------------------------------------
// A node (object OR group) with maskFor set is a mask: Rendered
// panes draw its target minus the mask's volume and don't draw the
// mask itself. A node with intersectFor set is an Intersection
// volume (the anti-mask): Rendered panes draw only the part of its
// target inside the volume and don't draw the volume itself.
// Either targets one object or group (group target = every object
// inside it); several may target the same node, and both kinds may
// apply at once ((target ∩ I…) − M…).
//
// A GROUP modifier's volume is the union of its descendant objects
// (nested groups included, reference planes ignored): a mask group
// subtracts every descendant volume; an Intersection group keeps
// the part of the target inside ANY descendant volume. The
// assignment lives on the group, so adding/removing/moving children
// updates the volume live. A descendant with its own assignment is
// its own modifier and is excluded from the ancestor group's volume.

export const ancestorsOf = (scene, id) => {
  const ancestors = [];
  const seen = new Set([id]);
  let parent = parentOf(scene, id);
  while (parent && !seen.has(parent)) {
    ancestors.push(parent);
    seen.add(parent);
    parent = parentOf(scene, parent);
  }
  return ancestors;
};

// A node's own boolean assignment: { kind:'mask'|'intersection',
// targetId } or null. Reference planes never carry one; a dangling
// target (deleted, or the node itself) is no assignment.
export const ownBooleanAssignment = (scene, id) => {
  const node = scene.nodes[id];
  if (!node || node.kind === 'reference' || node.kind === 'figure') return null;
  if (node.maskFor && node.maskFor !== id && scene.nodes[node.maskFor]
    && !['reference', 'figure'].includes(scene.nodes[node.maskFor].kind)) {
    return { kind: 'mask', targetId: node.maskFor };
  }
  if (node.intersectFor && node.intersectFor !== id
    && scene.nodes[node.intersectFor]
    && !['reference', 'figure'].includes(scene.nodes[node.intersectFor].kind)) {
    return { kind: 'intersection', targetId: node.intersectFor };
  }
  return null;
};

// The assignment governing node `id`: its own, else the nearest
// ancestor group's (a child of a mask/Intersection group is part
// of that volume). Returns { kind, targetId, modifierId } —
// modifierId is the node carrying the assignment — or null.
export const booleanAssignmentFor = (scene, id) => {
  for (const candidate of [id, ...ancestorsOf(scene, id)]) {
    const assignment = ownBooleanAssignment(scene, candidate);
    if (assignment) return { ...assignment, modifierId: candidate };
  }
  return null;
};

// Object ids making up modifier node `id`'s volume: itself for an
// object; every descendant object for a group, skipping subtrees
// that carry their own assignment (they are separate modifiers).
export const modifierVolumeObjectIds = (scene, id) => {
  const node = scene.nodes[id];
  if (!node) return [];
  if (node.kind === 'object') return [id];
  if (node.kind !== 'group') return [];
  const out = [];
  const walk = (groupId) => {
    for (const childId of scene.nodes[groupId]?.children ?? []) {
      const child = scene.nodes[childId];
      if (!child || ownBooleanAssignment(scene, childId)) continue;
      if (child.kind === 'object') out.push(childId);
      else if (child.kind === 'group') walk(childId);
    }
  };
  walk(id);
  return out;
};

// Modifier nodes (objects or groups) of `kind` whose assignment
// applies to object `id`: targeted directly or via an ancestor
// group of the target. A modifier never applies to its own volume
// objects (e.g. a mask inside the group it targets cuts its
// siblings, not itself).
const modifiersApplyingTo = (scene, id, kind) => {
  const targetChain = [id, ...ancestorsOf(scene, id)];
  return Object.values(scene.nodes).filter((node) => {
    const assignment = ownBooleanAssignment(scene, node.id);
    return assignment?.kind === kind
      && targetChain.includes(assignment.targetId)
      && !modifierVolumeObjectIds(scene, node.id).includes(id);
  });
};

// Mask VOLUME object ids whose cut applies to object `id` (a mask
// group expands to its descendant objects).
export const masksApplyingTo = (scene, id) => modifiersApplyingTo(scene, id, 'mask')
  .flatMap((node) => modifierVolumeObjectIds(scene, node.id))
  .filter((volumeId) => volumeId !== id);

// True when node `id` is a mask or part of a mask group's volume.
export const isMask = (scene, id) => (
  booleanAssignmentFor(scene, id)?.kind === 'mask'
);

// Intersection VOLUME object ids applying to object `id`, flattened
// (pickability/isolation checks); intersectionSetsApplyingTo keeps
// each modifier's volumes together — one set per modifier node,
// because a group volume is a union while separate Intersection
// modifiers narrow (target ∩ A ∩ B).
export const intersectionsApplyingTo = (scene, id) => (
  modifiersApplyingTo(scene, id, 'intersection')
    .flatMap((node) => modifierVolumeObjectIds(scene, node.id))
    .filter((volumeId) => volumeId !== id)
);

export const intersectionSetsApplyingTo = (scene, id) => (
  modifiersApplyingTo(scene, id, 'intersection')
    .map((node) => modifierVolumeObjectIds(scene, node.id)
      .filter((volumeId) => volumeId !== id))
    .filter((set) => set.length)
);

// Modifier NODES (objects or groups, either kind) whose cut/clip
// applies to object `id` — for naming them in readouts (the volume
// helpers above flatten groups to their descendant objects).
export const booleanModifiersApplyingTo = (scene, id) => [
  ...modifiersApplyingTo(scene, id, 'mask'),
  ...modifiersApplyingTo(scene, id, 'intersection'),
];

// True when node `id` is an Intersection volume or part of one.
export const isIntersection = (scene, id) => (
  booleanAssignmentFor(scene, id)?.kind === 'intersection'
);

// Either boolean modifier (mask or Intersection volume): hidden in
// Rendered panes, ghosted in Solids/Wireframe, not a solid itself.
export const isBooleanModifier = (scene, id) => (
  isMask(scene, id) || isIntersection(scene, id)
);

// The target a boolean modifier points at, or null (inherited from
// an ancestor modifier group for its volume objects).
export const booleanModifierTarget = (scene, id) => (
  booleanAssignmentFor(scene, id)?.targetId ?? null
);

// Clear mask/Intersection assignments pointing at any of `ids`
// (target deleted or group dissolved): those modifiers become
// ordinary nodes again.
export const clearMasksPointingAt = (scene, ids) => {
  const gone = new Set(ids);
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'reference' || node.kind === 'figure') continue;
    if (node.maskFor && gone.has(node.maskFor)) node.maskFor = null;
    if (node.intersectFor && gone.has(node.intersectFor)) {
      node.intersectFor = null;
    }
  }
};

export const clearIntersectionsPointingAt = clearMasksPointingAt;

// Local matrix of a node; world matrix walks up through parent groups.
// Library instance groups carry per-axis scale (transform-only
// configuration); ordinary nodes have none (scale baked).
export const localMatrix = (node) => compose(
  node.position, node.rotationDeg, node.scale ?? null,
);

export const worldMatrix = (scene, id) => {
  const chain = [];
  const seen = new Set();
  let current = id;
  while (current && scene.nodes[current] && !seen.has(current)) {
    seen.add(current);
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
  const { position, rotationDeg, scale } = decompose(local);
  scene.nodes[id].position = position;
  scene.nodes[id].rotationDeg = rotationDeg;
  // Preserve a library instance's scale through reparent/rotate
  // round-trips; ordinary nodes never gain a scale field.
  if (scene.nodes[id].scale) scene.nodes[id].scale = scale;
};

// Move a node by a world-space delta, whatever its parentage/rotation.
export const translateNodeWorld = (scene, id, delta) => {
  const m = worldMatrix(scene, id);
  m[12] += delta[0];
  m[13] += delta[1];
  m[14] += delta[2];
  setFromWorldMatrix(scene, id, m);
};

// Rotate a node about a world-space centroid around one world
// axis (transform gizmo): its world matrix is premultiplied by the
// rotation-about-centroid, so the node orbits the centroid and
// spins in place by the same angle, whatever its parentage.
export const rotateNodeWorldAbout = (scene, id, centroid, axis, degrees) => {
  if (!scene.nodes[id] || !centroid || !Number.isFinite(degrees) || !degrees) {
    return false;
  }
  const angle = degrees * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // Column-major rotation about one axis (mat4.js convention).
  const rotation = [
    [1, 0, 0, 0, 0, cos, sin, 0, 0, -sin, cos, 0, 0, 0, 0, 1],
    [cos, 0, -sin, 0, 0, 1, 0, 0, sin, 0, cos, 0, 0, 0, 0, 1],
    [cos, sin, 0, 0, -sin, cos, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  ][axis];
  // Translation part: centroid - R·centroid, so the centroid is fixed.
  rotation[12] = centroid[0]
    - (rotation[0] * centroid[0] + rotation[4] * centroid[1]
      + rotation[8] * centroid[2]);
  rotation[13] = centroid[1]
    - (rotation[1] * centroid[0] + rotation[5] * centroid[1]
      + rotation[9] * centroid[2]);
  rotation[14] = centroid[2]
    - (rotation[2] * centroid[0] + rotation[6] * centroid[1]
      + rotation[10] * centroid[2]);
  setFromWorldMatrix(scene, id, multiply(rotation, worldMatrix(scene, id)));
  return true;
};

// --- Apply Transforms -----------------------------------------------------------
// Bake a node's local position and/or rotation into what it holds
// and reset the baked component(s) to zero, world appearance
// identical (Blender Ctrl+A / Maya Freeze Transformations; scale
// is already baked by the inspector/gizmo, nodes carry none).
// Selection expands to descendants, processed parent-first: a
// group's baked matrix premultiplies each child's local transform
// (children keep their world transform, then their own apply
// bakes that), an object's vertices take the baked matrix, and a
// reference plane's quad offset/orientation (bakedPosition /
// bakedRotationDeg) absorbs it. The baked matrix is
// newLocal^-1 * oldLocal, which covers every mode uniformly:
// rotation-only keeps position, position-only keeps rotation
// (origin lands on the parent origin, geometry offset by
// R^-1 * position), all resets both.

export const APPLY_TRANSFORM_MODES = ['rotation', 'position', 'all'];

const applyExpandedIds = (scene, ids) => normalizeNodeSelection(scene, ids)
  .flatMap((id) => [id, ...descendantsOf(scene, id)]);

const applyWouldChangeNode = (node, mode) => {
  const nonzero = (vec) => (vec ?? []).some(
    (component) => Math.abs(component) > 1e-9,
  );
  return ((mode === 'rotation' || mode === 'all') && nonzero(node.rotationDeg))
    || ((mode === 'position' || mode === 'all') && nonzero(node.position));
};

// True when applying `mode` to the selection (descendants
// included) would change anything — the store uses this to keep
// a no-op apply out of the undo history.
export const applyTransformsWouldChange = (scene, ids, mode) => (
  APPLY_TRANSFORM_MODES.includes(mode)
  && applyExpandedIds(scene, ids)
    .some((id) => scene.nodes[id]?.kind !== 'figure'
      && applyWouldChangeNode(scene.nodes[id], mode))
);

export const applyTransforms = (scene, ids, mode) => {
  const result = {
    nodes: 0, objects: 0, groups: 0, references: 0, vertices: 0,
    madeSingleUser: [],
  };
  if (!APPLY_TRANSFORM_MODES.includes(mode)) return result;
  for (const id of applyExpandedIds(scene, ids)) {
    const node = scene.nodes[id];
    // Figures billboard from their position; nothing to bake,
    // and resetting the transform would move the figure.
    if (!node || node.kind === 'figure'
      || !applyWouldChangeNode(node, mode)) continue;
    const newPosition = mode === 'rotation' ? [...node.position] : [0, 0, 0];
    const newRotation = mode === 'position'
      ? [...node.rotationDeg] : [0, 0, 0];
    const baked = multiply(
      invert(compose(newPosition, newRotation)),
      compose(node.position, node.rotationDeg),
    );
    if (node.kind === 'group') {
      for (const childId of node.children ?? []) {
        const child = scene.nodes[childId];
        if (!child) continue;
        const local = multiply(
          baked, compose(child.position, child.rotationDeg),
        );
        const { position, rotationDeg } = decompose(local);
        child.position = position;
        child.rotationDeg = rotationDeg;
      }
      result.groups += 1;
    } else if (node.kind === 'reference') {
      normalizeReference(node);
      const { position, rotationDeg } = decompose(
        multiply(baked, referencePlaneMatrix(node)),
      );
      node.bakedPosition = position;
      node.bakedRotationDeg = rotationDeg;
      result.references += 1;
    } else if (node.kind === 'object' && node.mesh) {
      // Baking into shared vertices would move every sibling
      // instance; break the link first (appearance unchanged).
      if (isInstance(scene, id)) {
        makeSingleUser(scene, id);
        result.madeSingleUser.push(node.name);
      }
      node.mesh.vertices = node.mesh.vertices
        .map((vertex) => transformPoint(baked, vertex));
      result.objects += 1;
      result.vertices += node.mesh.vertices.length;
    }
    node.position = newPosition;
    node.rotationDeg = newRotation;
    result.nodes += 1;
  }
  return result;
};

// --- Set Origin to Pivot --------------------------------------------------------
// Permanently re-origin the selected node(s) onto a world-space
// pivot point: each node's origin lands exactly on the pivot
// (parent-adjusted local position), its rotation is kept, and
// what it holds is offset by newLocal^-1 * oldLocal so the world
// appearance is identical — an object's vertices, a group's
// children, a reference plane's baked quad (the same baked-
// matrix trick as Apply Transforms). An instance object is made
// single-user first: offsetting shared vertices would move every
// sibling. A group re-origin only rewrites child transforms, so
// instances inside it keep sharing. Nodes already originating
// at the pivot are skipped (no history-worthy change).

const isVec3Point = (v) => Array.isArray(v) && v.length === 3
  && v.every(Number.isFinite);

const originAtPivot = (scene, id, pivot) => {
  const origin = worldPosition(scene, id);
  return origin.every((c, axis) => Math.abs(c - pivot[axis]) <= 1e-9);
};

export const setOriginToPivotWouldChange = (scene, ids, pivot) => (
  isVec3Point(pivot)
  && normalizeNodeSelection(scene, ids)
    .some((id) => scene.nodes[id] && scene.nodes[id].kind !== 'figure'
      && !originAtPivot(scene, id, pivot))
);

export const setOriginToPivot = (scene, ids, pivot) => {
  const result = {
    nodes: 0, objects: 0, groups: 0, references: 0, vertices: 0,
    madeSingleUser: [],
  };
  if (!isVec3Point(pivot)) return result;
  for (const id of normalizeNodeSelection(scene, ids)) {
    const node = scene.nodes[id];
    if (!node || originAtPivot(scene, id, pivot)) continue;
    const parentId = parentOf(scene, id);
    const newPosition = parentId
      ? transformPoint(invert(worldMatrix(scene, parentId)), pivot)
      : [...pivot];
    const baked = multiply(
      invert(compose(newPosition, node.rotationDeg)),
      compose(node.position, node.rotationDeg),
    );
    if (node.kind === 'group') {
      for (const childId of node.children ?? []) {
        const child = scene.nodes[childId];
        if (!child) continue;
        const local = multiply(
          baked, compose(child.position, child.rotationDeg),
        );
        const { position, rotationDeg } = decompose(local);
        child.position = position;
        child.rotationDeg = rotationDeg;
      }
      result.groups += 1;
    } else if (node.kind === 'reference') {
      normalizeReference(node);
      const { position, rotationDeg } = decompose(
        multiply(baked, referencePlaneMatrix(node)),
      );
      node.bakedPosition = position;
      node.bakedRotationDeg = rotationDeg;
      result.references += 1;
    } else if (node.kind === 'object' && node.mesh) {
      if (isInstance(scene, id)) {
        makeSingleUser(scene, id);
        result.madeSingleUser.push(node.name);
      }
      node.mesh.vertices = node.mesh.vertices
        .map((vertex) => transformPoint(baked, vertex));
      result.objects += 1;
      result.vertices += node.mesh.vertices.length;
    } else continue;
    node.position = newPosition;
    result.nodes += 1;
  }
  return result;
};

// --- Normals (scene level) --------------------------------------------------------
// Flip Faces / Recalculate Outside over the selection. Targets
// for a flip are { nodeId, faceIndices } with faceIndices null =
// every face of that object; a plain id list (objects/groups)
// expands to descendant objects for recalculate.

const expandedObjectIds = (scene, ids) => [...new Set(
  applyExpandedIds(scene, ids)
    .filter((id) => scene.nodes[id]?.kind === 'object'),
)];

export const flipSceneFaces = (scene, targets) => {
  const result = { objects: 0, faces: 0 };
  const byNode = new Map(); // nodeId -> Set of indices, or null = all
  for (const target of targets ?? []) {
    const node = scene.nodes[target?.nodeId];
    if (node?.kind !== 'object' || !node.mesh) continue;
    if (!target.faceIndices) {
      byNode.set(target.nodeId, null);
    } else if (byNode.get(target.nodeId) !== null
      || !byNode.has(target.nodeId)) {
      const indices = byNode.get(target.nodeId) ?? new Set();
      target.faceIndices.forEach((index) => indices.add(index));
      byNode.set(target.nodeId, indices);
    }
  }
  // Two instances of one mesh in the target set flip the shared
  // faces once, not once per instance (which would cancel out).
  const byMesh = new Map();
  for (const [nodeId, faceIndices] of byNode) {
    const key = scene.nodes[nodeId].meshId ?? nodeId;
    if (!byMesh.has(key)) byMesh.set(key, { nodeId, faceIndices });
    else {
      const entry = byMesh.get(key);
      if (entry.faceIndices !== null) {
        if (faceIndices === null) entry.faceIndices = null;
        else faceIndices.forEach((index) => entry.faceIndices.add(index));
      }
    }
  }
  for (const { nodeId, faceIndices } of byMesh.values()) {
    const flipped = flipMeshFaces(
      scene.nodes[nodeId].mesh,
      faceIndices === null ? null : [...faceIndices],
    );
    if (flipped) {
      result.objects += 1;
      result.faces += flipped;
    }
  }
  return result;
};

// Recalculate Outside for the selected objects/groups (descendants
// included). dryRun plans without mutating, so the store can keep
// an already-outward selection out of the undo history.
export const recalculateSceneOutside = (scene, ids, { dryRun = false } = {}) => {
  const result = {
    objects: 0,
    faces: 0,
    facesFlipped: 0,
    components: 0,
    openComponents: 0,
    conflicts: 0,
    ambiguous: 0,
  };
  const seenMeshIds = new Set();
  for (const id of expandedObjectIds(scene, ids)) {
    // Shared mesh recalculates once, however many instances of
    // it are selected.
    const { mesh, meshId } = scene.nodes[id];
    if (meshId && seenMeshIds.has(meshId)) continue;
    if (meshId) seenMeshIds.add(meshId);
    if (!mesh?.faces?.length) continue;
    const plan = planRecalculateOutside(mesh);
    if (!dryRun) flipMeshFaces(mesh, plan.flipIndices);
    result.objects += 1;
    result.faces += mesh.faces.length;
    result.facesFlipped += plan.flipIndices.length;
    result.components += plan.components;
    result.openComponents += plan.openComponents;
    result.conflicts += plan.conflicts;
    result.ambiguous += plan.ambiguous;
  }
  return result;
};

// --- Element / vertex-set transforms -------------------------------------------
// Inspector position/scale apply to whatever is selected: a vertex,
// edge or face element, a whole object, or a group. Elements are
// { kind:'vertex', nodeId, index } | { kind:'edge', nodeId, a, b } |
// { kind:'face', nodeId, index }. Positions are world coordinates;
// edits move/scale the shared mesh vertices (adjacent faces follow),
// converting through the node's world matrix so rotated/grouped
// objects behave. Scale is a relative factor about the centroid,
// baked into vertices (nodes carry no scale of their own).

// Plural label for an element kind ("8 vertices", not "8 vertexs").
export const elementKindPlural = (kind) => ({
  vertex: 'vertices', edge: 'edges', face: 'faces',
}[kind] ?? 'elements');

export const elementVertexIndices = (scene, element) => {
  const node = scene.nodes[element?.nodeId];
  if (!node || node.kind !== 'object') return [];
  if (element.kind === 'vertex') {
    return element.index < node.mesh.vertices.length ? [element.index] : [];
  }
  if (element.kind === 'edge') {
    return [element.a, element.b]
      .filter((index) => index < node.mesh.vertices.length);
  }
  if (element.kind === 'face') return [...(node.mesh.faces[element.index] ?? [])];
  return [];
};

// Vertex targets for a node: itself for an object, every descendant
// object for a group, nothing for a reference plane.
export const nodeVertexTargets = (scene, id) => {
  const node = scene.nodes[id];
  if (!node) return [];
  if (node.kind === 'object') {
    return [{
      nodeId: id,
      indices: node.mesh.vertices.map((_, index) => index),
    }];
  }
  if (node.kind === 'group') {
    return descendantsOf(scene, id)
      .filter((childId) => scene.nodes[childId]?.kind === 'object')
      .map((childId) => ({
        nodeId: childId,
        indices: scene.nodes[childId].mesh.vertices.map((_, index) => index),
      }));
  }
  return [];
};

// Merge vertex targets per node with duplicate indices removed, so
// a vertex shared by several selected faces/edges is transformed
// (and counted in the centroid) exactly once. With `scene`, targets
// on instances of one shared mesh also merge (first node wins):
// transforming the same shared vertex once per instance would
// apply the edit multiple times. Centroid/bounds callers omit
// `scene` so every instance's placement still counts there.
export const dedupeTargets = (targets, scene = null) => {
  const byKey = new Map();
  for (const { nodeId, indices } of targets ?? []) {
    if (!nodeId || !indices?.length) continue;
    const key = scene?.nodes[nodeId]?.meshId ?? nodeId;
    if (!byKey.has(key)) byKey.set(key, { nodeId, indices: new Set() });
    indices.forEach((index) => byKey.get(key).indices.add(index));
  }
  return [...byKey.values()].map(({ nodeId, indices }) => ({
    nodeId,
    indices: [...indices].sort((a, b) => a - b),
  }));
};

// Vertex targets for a set of elements (marquee/shift-click sets),
// deduped across elements and objects.
export const elementTargets = (scene, elements) => dedupeTargets(
  (elements ?? []).map((element) => ({
    nodeId: element?.nodeId,
    indices: elementVertexIndices(scene, element),
  })),
);

export const targetsCentroidWorld = (scene, targets) => {
  const sum = [0, 0, 0];
  let count = 0;
  for (const { nodeId, indices } of dedupeTargets(targets)) {
    const matrix = worldMatrix(scene, nodeId);
    const { vertices } = scene.nodes[nodeId].mesh;
    for (const index of indices) {
      const world = transformPoint(matrix, vertices[index]);
      sum[0] += world[0];
      sum[1] += world[1];
      sum[2] += world[2];
      count += 1;
    }
  }
  return count ? sum.map((c) => c / count) : null;
};

// World centroid of a selected element (vertex: its own position).
export const elementCentroidWorld = (scene, element) => targetsCentroidWorld(
  scene,
  [{ nodeId: element?.nodeId, indices: elementVertexIndices(scene, element) }],
);

// World centroid of an element set: average of the unique vertices
// the set covers (shared vertices counted once).
export const elementsCentroidWorld = (scene, elements) => targetsCentroidWorld(
  scene, elementTargets(scene, elements),
);

// World centroid of a node's mesh vertices (group: all descendants;
// reference plane: its origin, it has no mesh to average).
export const nodeCentroidWorld = (scene, id) => (
  targetsCentroidWorld(scene, nodeVertexTargets(scene, id))
  ?? (scene.nodes[id] ? worldPosition(scene, id) : null)
);

// --- Drag snap candidates -----------------------------------------------------
// Snap points for vertex-based drag snapping (src/model/drag-snap.js):
// every world vertex of the dragged selection, node origins and
// reference-plane corners as regular candidates, plus the centroid
// marked `fallback` (eligible beyond the snap threshold, so a drag
// always lands on the grid by *something*). Labels name the point
// for the status bar ("vertex 3 of Box A").

const vertexSnapCandidates = (scene, targets) => {
  const candidates = [];
  for (const { nodeId, indices } of dedupeTargets(targets)) {
    const node = scene.nodes[nodeId];
    if (node?.kind !== 'object') continue;
    const matrix = worldMatrix(scene, nodeId);
    for (const index of indices) {
      const vertex = node.mesh?.vertices?.[index];
      if (!vertex) continue;
      candidates.push({
        point: transformPoint(matrix, vertex),
        kind: 'vertex',
        label: `vertex ${index} of ${node.name}`,
        nodeId,
        index,
      });
    }
  }
  return candidates;
};

const referenceSnapCandidates = (scene, id) => {
  const node = scene.nodes[id];
  if (node?.kind !== 'reference') return [];
  const matrix = worldMatrix(scene, id);
  return referenceCorners(node).map((corner) => ({
    point: transformPoint(matrix, corner),
    kind: 'corner',
    label: `corner of ${node.name}`,
    nodeId: id,
    index: null,
  }));
};

const centroidFallback = (point) => (point ? [{
  point: [...point],
  kind: 'centroid',
  label: 'centroid',
  nodeId: null,
  index: null,
  fallback: true,
}] : []);

// Element drag: the selected elements' vertices + their centroid.
export const snapCandidatesForTargets = (scene, targets, centroid = null) => [
  ...vertexSnapCandidates(scene, targets),
  ...centroidFallback(centroid ?? targetsCentroidWorld(scene, targets)),
];

// Node drag: descendant objects' vertices, reference corners,
// each dragged node's origin, + the combined centroid (of the
// vertices, or of the origins when there are no vertices).
export const snapCandidatesForNodes = (scene, ids, centroid = null) => {
  const targets = (ids ?? []).flatMap((id) => nodeVertexTargets(scene, id));
  const candidates = vertexSnapCandidates(scene, targets);
  const origins = [];
  for (const id of ids ?? []) {
    const node = scene.nodes[id];
    if (!node) continue;
    const point = worldPosition(scene, id);
    origins.push(point);
    candidates.push({
      point,
      kind: 'origin',
      label: `origin of ${node.name}`,
      nodeId: id,
      index: null,
    });
    const referenceIds = node.kind === 'reference'
      ? [id]
      : descendantsOf(scene, id)
        .filter((childId) => scene.nodes[childId]?.kind === 'reference');
    for (const referenceId of referenceIds) {
      candidates.push(...referenceSnapCandidates(scene, referenceId));
    }
  }
  const centre = centroid ?? targetsCentroidWorld(scene, targets)
    ?? (origins.length
      ? [0, 1, 2].map((axis) => origins.reduce(
        (sum, point) => sum + point[axis], 0,
      ) / origins.length)
      : null);
  return [...candidates, ...centroidFallback(centre)];
};

// Gizmo drag: whatever the selection is (elements or nodes),
// with the gizmo centroid as the fallback point. Locked
// reference planes don't move under the gizmo, so their corners
// are not snap candidates either.
export const snapCandidatesForSelection = (scene, selection, centroid = null) => {
  if (selection?.elements?.length) {
    return snapCandidatesForTargets(
      scene, elementTargets(scene, selection.elements), centroid,
    );
  }
  const ids = (selection?.nodes ?? []).filter((id) => {
    const node = scene.nodes[id];
    return node && !(node.kind === 'reference' && node.locked);
  });
  return snapCandidatesForNodes(scene, ids, centroid);
};

// Shift alignment sources for a Move-gizmo drag: every vertex of
// every object in `objectIds` (the caller passes the pane's
// pickable objects — all scene objects, pure masks excluded in
// Rendered panes), minus the dragged vertices themselves, minus
// whatever `isVisible(candidate)` rejects (the caller applies
// the pane's occlusion rules: Solids/Rendered only directly
// visible vertices, Wireframe through). Same-object vertices
// that aren't being dragged are valid sources — aligning a
// pulled corner with its own object's far corner is the point.
export const alignmentSourceCandidates = (
  scene, objectIds, draggedCandidates, isVisible = () => true,
) => {
  const draggedKeys = new Set((draggedCandidates ?? [])
    .filter((c) => c?.kind === 'vertex' && c.nodeId != null)
    .map((c) => `${c.nodeId}:${c.index}`));
  const candidates = [];
  for (const nodeId of objectIds ?? []) {
    const node = scene.nodes[nodeId];
    if (node?.kind !== 'object') continue;
    const targets = [{
      nodeId,
      indices: (node.mesh?.vertices ?? []).map((_, index) => index),
    }];
    for (const candidate of vertexSnapCandidates(scene, targets)) {
      if (draggedKeys.has(`${candidate.nodeId}:${candidate.index}`)) continue;
      if (!isVisible(candidate)) continue;
      candidates.push(candidate);
    }
  }
  return candidates;
};

// --- Shift edge-line alignment candidates ------------------------------------
// World-space edge segments for drag-snap.js
// solveEdgeAlignmentSnap. A dragged edge must translate rigidly
// with the drag, so element drags contribute only edges whose
// BOTH endpoints are in the dragged target set (a lone vertex
// drag deforms its incident edges — vertex alignment covers it;
// an edge/face drag carries its boundary). Node drags contribute
// every descendant object's edges plus reference-plane borders.

const objectEdgeCandidates = (scene, nodeId, onlyIndices = null) => {
  const node = scene.nodes[nodeId];
  if (node?.kind !== 'object' || !node.mesh) return [];
  const matrix = worldMatrix(scene, nodeId);
  const world = node.mesh.vertices.map((v) => transformPoint(matrix, v));
  return edgesOf(node.mesh)
    .filter(([a, b]) => !onlyIndices
      || (onlyIndices.has(a) && onlyIndices.has(b)))
    .map(([a, b]) => ({
      a: world[a],
      b: world[b],
      kind: 'edge',
      label: `edge ${a}–${b} of ${node.name}`,
      nodeId,
      aIndex: a,
      bIndex: b,
    }));
};

const referenceEdgeCandidates = (scene, nodeId) => {
  const node = scene.nodes[nodeId];
  if (node?.kind !== 'reference') return [];
  const matrix = worldMatrix(scene, nodeId);
  const corners = referenceCorners(node)
    .map((corner) => transformPoint(matrix, corner));
  return corners.map((a, i) => ({
    a,
    b: corners[(i + 1) % corners.length],
    kind: 'edge',
    label: `border of ${node.name}`,
    nodeId,
    aIndex: null,
    bIndex: null,
  }));
};

export const edgeCandidatesForTargets = (scene, targets) => (
  dedupeTargets(targets).flatMap(({ nodeId, indices }) => (
    objectEdgeCandidates(scene, nodeId, new Set(indices))
  ))
);

export const edgeCandidatesForNodes = (scene, ids) => {
  const edges = [];
  for (const id of ids ?? []) {
    const node = scene.nodes[id];
    if (!node) continue;
    if (node.kind === 'object') edges.push(...objectEdgeCandidates(scene, id));
    else if (node.kind === 'reference') {
      edges.push(...referenceEdgeCandidates(scene, id));
    } else if (node.kind === 'group') {
      for (const childId of descendantsOf(scene, id)) {
        const child = scene.nodes[childId];
        if (child?.kind === 'object') {
          edges.push(...objectEdgeCandidates(scene, childId));
        } else if (child?.kind === 'reference') {
          edges.push(...referenceEdgeCandidates(scene, childId));
        }
      }
    }
  }
  return edges;
};

// Gizmo drag: same selection split as snapCandidatesForSelection
// (locked reference planes don't move, so their borders aren't
// dragged edges either).
export const edgeCandidatesForSelection = (scene, selection) => {
  if (selection?.elements?.length) {
    return edgeCandidatesForTargets(
      scene, elementTargets(scene, selection.elements),
    );
  }
  const ids = (selection?.nodes ?? []).filter((id) => {
    const node = scene.nodes[id];
    return node && !(node.kind === 'reference' && node.locked);
  });
  return edgeCandidatesForNodes(scene, ids);
};

// Shift edge-line alignment sources: every edge of every object
// in `objectIds` (the pane's pickable objects, like vertex
// sources), minus the dragged edges themselves, minus whatever
// `isVisible(edge)` rejects (caller applies occlusion: an edge
// with a visible midpoint or endpoint in Solids/Rendered, every
// edge in Wireframe). Same-object edges that aren't being
// dragged are valid sources.
export const alignmentSourceEdges = (
  scene, objectIds, draggedEdges, isVisible = () => true,
) => {
  const draggedKeys = new Set((draggedEdges ?? [])
    .filter((e) => e?.nodeId != null && e.aIndex != null)
    .map((e) => `${e.nodeId}:${Math.min(e.aIndex, e.bIndex)}`
      + `:${Math.max(e.aIndex, e.bIndex)}`));
  const edges = [];
  for (const nodeId of objectIds ?? []) {
    for (const edge of objectEdgeCandidates(scene, nodeId)) {
      const key = `${edge.nodeId}:${edge.aIndex}:${edge.bIndex}`;
      if (draggedKeys.has(key)) continue;
      if (!isVisible(edge)) continue;
      edges.push(edge);
    }
  }
  return edges;
};

// --- World-space bounds (Frame) ----------------------------------------------
// Bounds are plain { min:[x,y,z], max:[x,y,z] } so the model layer
// stays Three-free and unit-testable; ThreeView converts to Box3.

const emptyBounds = () => ({
  min: [Infinity, Infinity, Infinity],
  max: [-Infinity, -Infinity, -Infinity],
});

const expandBounds = (bounds, point) => {
  if (!point?.every(Number.isFinite)) return bounds;
  for (let axis = 0; axis < 3; axis += 1) {
    bounds.min[axis] = Math.min(bounds.min[axis], point[axis]);
    bounds.max[axis] = Math.max(bounds.max[axis], point[axis]);
  }
  return bounds;
};

const finishBounds = (bounds) => (
  bounds.min.every(Number.isFinite) ? bounds : null
);

const expandNodeBounds = (scene, id, bounds, visited = new Set()) => {
  const node = scene.nodes[id];
  if (!node || visited.has(id)) return bounds;
  visited.add(id);
  if (node.kind === 'group') {
    const before = [...bounds.min];
    for (const childId of node.children ?? []) {
      expandNodeBounds(scene, childId, bounds, visited);
    }
    // An empty group still has a place in the world; frame its origin
    // rather than falling back to the whole scene.
    if (before.every((value, axis) => value === bounds.min[axis])) {
      expandBounds(bounds, worldPosition(scene, id));
    }
    return bounds;
  }
  if (node.kind === 'reference') {
    const matrix = worldMatrix(scene, id);
    for (const corner of referenceCorners(node)) {
      expandBounds(bounds, transformPoint(matrix, corner));
    }
    return bounds;
  }
  if (node.kind === 'figure') {
    // Billboard: width spans both horizontal axes (it turns to
    // face each pane), height stands up from the feet.
    const feet = worldPosition(scene, id);
    const halfWidth = figureWidth(node) / 2;
    expandBounds(bounds, [feet[0] - halfWidth, feet[1], feet[2] - halfWidth]);
    expandBounds(bounds, [
      feet[0] + halfWidth, feet[1] + node.height, feet[2] + halfWidth,
    ]);
    return bounds;
  }
  if (node.kind === 'object') {
    const matrix = worldMatrix(scene, id);
    const vertices = node.mesh?.vertices ?? [];
    if (!vertices.length) expandBounds(bounds, worldPosition(scene, id));
    for (const vertex of vertices) {
      expandBounds(bounds, transformPoint(matrix, vertex));
    }
  }
  return bounds;
};

// Bounds of one node: an object mesh, a group's descendants
// (objects and reference planes), or a reference plane's corners.
export const nodeBoundsWorld = (scene, id) => finishBounds(
  expandNodeBounds(scene, id, emptyBounds()),
);

// Wall In: generate wall/ceiling/floor boxes surrounding the
// reference node's world axis-aligned bbox (wall-in.js plans the
// geometry; a rotated reference walls in its world bbox). The
// boxes land in a new "<reference> Walls" group inserted beside
// the reference (same parent), inheriting the reference's
// default material (a group's first descendant object's).
// Returns { groupId, childIds, specs, ... } or { error } with
// the scene untouched.
export const generateWallIn = (scene, referenceId, options = {}) => {
  const reference = scene.nodes[referenceId];
  if (!reference || reference.kind === 'reference') {
    return { error: 'Select an object or group first' };
  }
  const bounds = nodeBoundsWorld(scene, referenceId);
  const plan = planWallIn(bounds, options);
  if (plan.error) return plan;

  ensureSceneMaterials(scene);
  const materialSource = reference.kind === 'object'
    ? reference
    : descendantsOf(scene, referenceId)
      .map((id) => scene.nodes[id])
      .find((node) => node?.kind === 'object');
  const color = materialSource?.color ?? PALETTE[0];
  const materialId = materialSource?.materialId
    ?? ensureMaterialForColor(scene, color);

  const existingNames = Object.values(scene.nodes)
    .map((node) => node.name);
  const baseName = `${reference.name} Walls`;
  const groupName = existingNames.includes(baseName)
    ? nextDuplicateName(baseName, existingNames) : baseName;
  const centre = bounds.min.map(
    (value, axis) => (value + bounds.max[axis]) / 2,
  );
  const groupId = allocId(scene);
  scene.nodes[groupId] = {
    id: groupId,
    kind: 'group',
    name: groupName,
    children: [],
    position: [...centre],
    rotationDeg: [0, 0, 0],
    maskFor: null,
    intersectFor: null,
    locked: false,
    visibility: 'on',
    visible: true,
  };
  // Beside the reference in its parent (or the root), so the
  // outliner keeps the walls next to what they surround.
  const parentId = parentOf(scene, referenceId);
  const siblings = parentId ? scene.nodes[parentId].children : scene.roots;
  const referenceIndex = siblings.indexOf(referenceId);
  siblings.splice(
    referenceIndex >= 0 ? referenceIndex + 1 : siblings.length,
    0, groupId,
  );
  // Group origin at the reference centre with no world rotation,
  // whatever the parent's transform; children then take their
  // exact world placements under it.
  setFromWorldMatrix(scene, groupId, compose(centre, [0, 0, 0]));

  const childIds = [];
  for (const spec of plan.specs) {
    const id = allocId(scene);
    const mesh = createBoxMesh(...spec.size);
    const meshId = allocMeshId(scene);
    scene.meshes[meshId] = {
      id: meshId, mesh, materialId, color, primitive: null,
    };
    scene.nodes[id] = {
      id,
      kind: 'object',
      name: spec.name,
      color,
      materialId,
      mesh,
      meshId,
      position: [...spec.position],
      rotationDeg: [0, 0, 0],
      maskFor: null,
      intersectFor: null,
      locked: false,
      visibility: 'on',
      visible: true,
    };
    scene.nodes[groupId].children.push(id);
    setFromWorldMatrix(scene, id, compose(spec.position, [0, 0, 0]));
    childIds.push(id);
  }
  return { ...plan, groupId, groupName, childIds, bounds };
};

// Bounds of everything Frame should show with no selection: every
// effectively-On object and reference plane (Ghost/Off nodes are
// non-disruptive background and must not widen the shot; an
// explicit selection still frames them via selectionBoundsWorld).
// Null for an empty / fully ghosted scene.
export const sceneBoundsWorld = (scene) => {
  const bounds = emptyBounds();
  for (const node of Object.values(scene.nodes)) {
    if (!['object', 'reference', 'figure'].includes(node.kind)) continue;
    if (effectiveVisibility(scene, node.id) !== 'on') continue;
    expandNodeBounds(scene, node.id, bounds);
  }
  return finishBounds(bounds);
};

// Bounds of the current selection, or null when nothing usable is
// selected. Element selections frame only the selected vertices /
// edge endpoints / face rings — selection.nodes merely mirrors the
// owners there and must not widen the shot to whole objects. Node
// selections expand groups; an explicitly selected reference plane
// frames even when hidden (it was picked in the outliner).
export const selectionBoundsWorld = (scene, selection) => {
  const bounds = emptyBounds();
  const elements = selection?.elements ?? [];
  if (elements.length) {
    for (const { nodeId, indices } of elementTargets(scene, elements)) {
      const node = scene.nodes[nodeId];
      if (node?.kind !== 'object') continue;
      const matrix = worldMatrix(scene, nodeId);
      for (const index of indices) {
        if (!Number.isInteger(index) || index < 0) continue;
        const vertex = node.mesh?.vertices?.[index];
        if (vertex) expandBounds(bounds, transformPoint(matrix, vertex));
      }
    }
    return finishBounds(bounds);
  }
  const visited = new Set();
  for (const id of selection?.nodes ?? []) {
    expandNodeBounds(scene, id, bounds, visited);
  }
  return finishBounds(bounds);
};

// World bounds of explicit vertex targets (dimension fields):
// element sets and object/group descendants share this, so the
// measured box is exactly the vertices a resize would scale.
export const targetsBoundsWorld = (scene, targets) => {
  const bounds = emptyBounds();
  for (const { nodeId, indices } of dedupeTargets(targets)) {
    const node = scene.nodes[nodeId];
    if (node?.kind !== 'object') continue;
    const matrix = worldMatrix(scene, nodeId);
    for (const index of indices) {
      const vertex = node.mesh?.vertices?.[index];
      if (vertex) expandBounds(bounds, transformPoint(matrix, vertex));
    }
  }
  return finishBounds(bounds);
};

// What Frame (F) should fit: the selection when there is one, the
// whole scene otherwise. `framedSelection` lets the UI say which.
export const frameBoundsWorld = (scene, selection) => {
  const selected = selectionBoundsWorld(scene, selection);
  if (selected) return { bounds: selected, framedSelection: true };
  return { bounds: sceneBoundsWorld(scene), framedSelection: false };
};

// Move an element's vertices by a world-space delta.
export const moveElementWorld = (scene, element, delta) => {
  const indices = elementVertexIndices(scene, element);
  if (!indices.length) return false;
  const local = transformDirection(
    invert(worldMatrix(scene, element.nodeId)), delta,
  );
  const { vertices } = scene.nodes[element.nodeId].mesh;
  for (const index of indices) {
    vertices[index] = vertices[index].map((c, axis) => c + local[axis]);
  }
  return true;
};

// Move vertex targets by a world-space delta (deduped).
export const moveTargetsWorld = (scene, targets, delta) => {
  const usable = dedupeTargets(targets, scene)
    .filter((target) => scene.nodes[target.nodeId]?.kind === 'object');
  if (!usable.length) return false;
  for (const { nodeId, indices } of usable) {
    const local = transformDirection(invert(worldMatrix(scene, nodeId)), delta);
    const { vertices } = scene.nodes[nodeId].mesh;
    for (const index of indices) {
      vertices[index] = vertices[index].map((c, axis) => c + local[axis]);
    }
  }
  return true;
};

export const moveElementsWorld = (scene, elements, delta) => moveTargetsWorld(
  scene, elementTargets(scene, elements), delta,
);

// Rotate vertex targets about a world centroid around one world
// axis by `degrees` (right-hand rule). Each vertex goes world ->
// rotated -> local, so node/group rotation is honoured and
// distances to the centroid are preserved. Returns false on a bad
// angle or empty target set, leaving the scene untouched.
export const rotateTargetsWorld = (scene, targets, centroid, axis, degrees) => {
  if (!Number.isFinite(degrees) || !degrees || !centroid) return false;
  const usable = dedupeTargets(targets, scene)
    .filter((target) => scene.nodes[target.nodeId]?.kind === 'object');
  if (!usable.length) return false;
  const angle = degrees * Math.PI / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const [u, v] = [0, 1, 2].filter((a) => a !== axis);
  // Sign so rotation about +axis follows the right-hand rule:
  // rotating the u axis toward v when (axis, u, v) is right-handed.
  const sign = (axis === 0 && u === 1) || (axis === 1 && u === 2)
    || (axis === 2 && u === 0) ? 1 : -1;
  for (const { nodeId, indices } of usable) {
    const matrix = worldMatrix(scene, nodeId);
    const inverse = invert(matrix);
    const { vertices } = scene.nodes[nodeId].mesh;
    for (const index of indices) {
      const world = transformPoint(matrix, vertices[index]);
      const du = world[u] - centroid[u];
      const dv = world[v] - centroid[v];
      world[u] = centroid[u] + du * cos - sign * dv * sin;
      world[v] = centroid[v] + sign * du * sin + dv * cos;
      vertices[index] = transformPoint(inverse, world);
    }
  }
  return true;
};

export const rotateElementsWorld = (scene, elements, axis, degrees) => (
  rotateTargetsWorld(
    scene,
    elementTargets(scene, elements),
    elementsCentroidWorld(scene, elements),
    axis,
    degrees,
  )
);

// Scale vertex targets about a world centroid along one world axis
// by `factor` (> 0). Each vertex goes world -> scaled -> local, so
// rotation/grouping are honoured and a face shrinks in its plane
// when scaled along in-plane axes. Returns false on a bad factor or
// empty target set, leaving the scene untouched.
export const scaleTargetsWorld = (scene, targets, centroid, axis, factor) => {
  if (!Number.isFinite(factor) || factor <= 0 || !centroid) return false;
  const usable = dedupeTargets(targets, scene)
    .filter((target) => scene.nodes[target.nodeId]?.kind === 'object');
  if (!usable.length) return false;
  for (const { nodeId, indices } of usable) {
    const matrix = worldMatrix(scene, nodeId);
    const inverse = invert(matrix);
    const { vertices } = scene.nodes[nodeId].mesh;
    for (const index of indices) {
      const world = transformPoint(matrix, vertices[index]);
      world[axis] = centroid[axis] + (world[axis] - centroid[axis]) * factor;
      vertices[index] = transformPoint(inverse, world);
    }
  }
  return true;
};

export const scaleElementWorld = (scene, element, axis, factor) => scaleTargetsWorld(
  scene,
  [{ nodeId: element?.nodeId, indices: elementVertexIndices(scene, element) }],
  elementCentroidWorld(scene, element),
  axis,
  factor,
);

export const scaleNodeWorld = (scene, id, axis, factor) => scaleTargetsWorld(
  scene,
  nodeVertexTargets(scene, id),
  nodeCentroidWorld(scene, id),
  axis,
  factor,
);

// Group two or more nodes under a new group placed at their
// centroid. The nodes may live anywhere: siblings inside a group
// form a subgroup in place, two root groups form a nested parent
// group, and nodes from different parents are pulled together
// under their lowest common ancestor (the root when there is
// none). A selected descendant of another selected node is
// redundant (the ancestor covers it) and dropped. Children keep
// their exact world transforms; parents left empty by the move
// are removed (masks pointing at them clear). Returns group id.
export const groupNodes = (scene, ids) => {
  repairSceneHierarchy(scene);
  const unique = normalizeNodeSelection(scene, ids);
  if (unique.length < 2) throw new Error('Select at least two items to group');
  const worldMatrices = new Map(unique.map((id) => [id, worldMatrix(scene, id)]));
  const centroid = unique
    .map((id) => worldPosition(scene, id))
    .reduce((acc, p) => acc.map((c, axis) => c + p[axis] / unique.length), [0, 0, 0]);
  // Destination: the lowest common ancestor group, or the root.
  // Ancestor chains are nearest-first, so the first entry of the
  // first chain present in every other chain is the lowest.
  const chains = unique.map((id) => ancestorsOf(scene, id));
  const destinationId = chains[0].find(
    (ancestor) => chains.every((chain) => chain.includes(ancestor)),
  ) ?? null;
  const destinationChildren = destinationId
    ? scene.nodes[destinationId].children
    : scene.roots;
  // Insert where the earliest selected direct child sat, so the
  // outliner order stays put; append when none was a direct child.
  const directIndices = unique
    .map((id) => destinationChildren.indexOf(id))
    .filter((index) => index >= 0);
  const insertIndex = directIndices.length
    ? Math.min(...directIndices)
    : destinationChildren.length;
  const oldParents = new Set(unique.map((id) => parentOf(scene, id)));
  for (const id of unique) {
    const parentId = parentOf(scene, id);
    const siblings = parentId ? scene.nodes[parentId].children : scene.roots;
    const index = siblings.indexOf(id);
    if (index >= 0) siblings.splice(index, 1);
  }
  const groupId = allocId(scene);
  const usedNames = new Set(Object.values(scene.nodes).map((n) => n.name));
  let groupNumber = Object.values(scene.nodes)
    .filter((n) => n.kind === 'group').length + 1;
  while (usedNames.has(`Group ${groupNumber}`)) groupNumber += 1;
  scene.nodes[groupId] = {
    id: groupId,
    kind: 'group',
    name: `Group ${groupNumber}`,
    children: [...unique],
    position: [...centroid],
    rotationDeg: [0, 0, 0],
    maskFor: null,
    intersectFor: null,
    locked: false,
    visibility: 'on',
    visible: true,
  };
  // The destination list may have shrunk when direct children were
  // removed from it; the insert index was in pre-removal terms, and
  // every removed direct child at/after it shifts the slot left by
  // the number removed before it — which is none, since it is the
  // earliest. Clamp for safety.
  const siblingsNow = destinationId
    ? scene.nodes[destinationId].children
    : scene.roots;
  siblingsNow.splice(Math.min(insertIndex, siblingsNow.length), 0, groupId);
  // Place the group at the world centroid with no world rotation,
  // whatever the destination parent's transform, then restore each
  // child's exact world transform under it.
  setFromWorldMatrix(scene, groupId, compose(centroid, [0, 0, 0]));
  for (const id of unique) setFromWorldMatrix(scene, id, worldMatrices.get(id));
  // Prune groups this move emptied, up the chain (never the
  // destination, which now holds the new group).
  for (const parentId of oldParents) {
    let current = parentId;
    while (current && current !== destinationId
      && scene.nodes[current]?.kind === 'group'
      && !scene.nodes[current].children.length) {
      const grandparentId = parentOf(scene, current);
      const siblings = grandparentId
        ? scene.nodes[grandparentId].children
        : scene.roots;
      const index = siblings.indexOf(current);
      if (index >= 0) siblings.splice(index, 1);
      delete scene.nodes[current];
      clearMasksPointingAt(scene, [current]);
      current = grandparentId;
    }
  }
  return groupId;
};

// Dissolve a group; its children take its place in the same parent
// (or the root), in order, with world transforms kept. Ungrouping
// an inner group therefore leaves the outer group intact. A mask
// group's assignment transfers to its direct children (each keeps
// cutting the target — same total volume); an Intersection group's
// transfers only to a single child, since several children each
// intersecting would narrow (∩A∩B) instead of keeping the union —
// otherwise the assignment dissolves with the group.
export const ungroupNode = (scene, groupId) => {
  repairSceneHierarchy(scene);
  const group = scene.nodes[groupId];
  if (!group || group.kind !== 'group') throw new Error('Select a group to ungroup');
  if (group.library) {
    throw new Error('Library items cannot be ungrouped — '
      + 'open the item JSON to edit it');
  }
  const children = [...(group.children ?? [])]
    .filter((id) => scene.nodes[id]);
  const worldMatrices = new Map(children.map((id) => [id, worldMatrix(scene, id)]));
  const assignment = ownBooleanAssignment(scene, groupId);
  clearMasksPointingAt(scene, [groupId]);
  if (assignment && assignment.targetId !== groupId) {
    const inheritors = assignment.kind === 'mask'
      ? children.filter((id) => !['reference', 'figure'].includes(scene.nodes[id].kind)
        && !ownBooleanAssignment(scene, id))
      : (children.length === 1
        && !['reference', 'figure'].includes(scene.nodes[children[0]].kind)
        && !ownBooleanAssignment(scene, children[0])
        ? children : []);
    for (const id of inheritors) {
      if (assignment.kind === 'mask') scene.nodes[id].maskFor = assignment.targetId;
      else scene.nodes[id].intersectFor = assignment.targetId;
    }
  }
  const parentId = parentOf(scene, groupId);
  const siblings = parentId ? scene.nodes[parentId].children : scene.roots;
  const index = siblings.indexOf(groupId);
  if (index >= 0) siblings.splice(index, 1, ...children);
  else siblings.push(...children);
  delete scene.nodes[groupId];
  for (const [id, matrix] of worldMatrices) setFromWorldMatrix(scene, id, matrix);
  return children;
};

// --- Reparenting (outliner drag / Move to Group) ---------------------------
// Move one or more nodes under a destination group (or the root,
// parentId null), optionally at an insertion index in the
// destination list. The index is in pre-move list terms — the
// position the insertion line sat at before the dragged rows were
// lifted out — so dropping "after row N" is index N+1 whether or
// not a dragged row sat above it. World transforms are preserved
// exactly (local position/rotation are recomputed under the new
// parent, like group/ungroup). Empty groups left behind are kept:
// dragging the last child out does not dissolve the group.
//
// planReparent validates without mutating, so the outliner can
// paint a drop target valid/invalid while dragging and the store
// can refuse with a reason and no undo step. A destination that is
// a dragged node or inside a dragged subtree would create a cycle
// and is refused; landing exactly where the nodes already sit is
// an unchanged no-op.
export const planReparent = (scene, ids, parentId = null, index = null) => {
  const moved = normalizeNodeSelection(scene, ids);
  const refuse = (reason) => ({
    ok: false, changed: false, ids: moved, parentId, index, reason,
  });
  if (!moved.length) return refuse('nothing to move');
  if (parentId !== null && scene.nodes[parentId]?.kind !== 'group') {
    return refuse('destination is not a group');
  }
  if (parentId !== null && moved.some(
    (id) => id === parentId || descendantsOf(scene, id).includes(parentId),
  )) {
    return refuse('a group cannot move into itself or its own descendant');
  }
  const destination = parentId
    ? scene.nodes[parentId].children
    : scene.roots;
  const insertAt = index === null || index === undefined
    ? destination.length
    : Math.max(0, Math.min(Math.trunc(index), destination.length));
  if (!Number.isFinite(insertAt)) return refuse('invalid insertion point');
  // Rows lifted out of the destination list itself shift the
  // insertion point left by however many sat above it.
  const liftedAbove = moved.filter((id) => {
    const at = destination.indexOf(id);
    return at >= 0 && at < insertAt;
  }).length;
  const adjustedIndex = insertAt - liftedAbove;
  const remaining = destination.filter((id) => !moved.includes(id));
  const result = [
    ...remaining.slice(0, adjustedIndex),
    ...moved,
    ...remaining.slice(adjustedIndex),
  ];
  const sameParent = moved.every((id) => parentOf(scene, id) === parentId);
  const changed = !sameParent
    || result.length !== destination.length
    || result.some((id, at) => destination[at] !== id);
  return {
    ok: true,
    changed,
    ids: moved,
    parentId,
    index: insertAt,
    adjustedIndex,
    reason: changed ? null : 'already there',
  };
};

export const reparentNodes = (scene, ids, parentId = null, index = null) => {
  const plan = planReparent(scene, ids, parentId, index);
  if (!plan.ok || !plan.changed) return plan;
  const worldMatrices = new Map(
    plan.ids.map((id) => [id, worldMatrix(scene, id)]),
  );
  for (const id of plan.ids) detachNode(scene, id);
  const destination = parentId
    ? scene.nodes[parentId].children
    : scene.roots;
  destination.splice(plan.adjustedIndex, 0, ...plan.ids);
  for (const id of plan.ids) setFromWorldMatrix(scene, id, worldMatrices.get(id));
  return plan;
};

// Copy a node (and descendants for groups) offset in world space.
// Plain duplicate deep-copies meshes (independent from the source;
// instances inside a copied group stay instances of each other).
// Linked duplicate (instances) keeps each object's meshId, so the
// copy shares geometry/materials/segments with the source and
// edits propagate both ways; transform/name/visibility are its own.
export const duplicateNode = (scene, id, offset = [1, 0, 1], { linked = false } = {}) => {
  repairSceneHierarchy(scene);
  syncSharedMeshes(scene);
  if (!scene.nodes[id]) return null;
  // Linked group: stamp the source subtree with a linked identity
  // first so the copy inherits corresponding linkKeys. Library
  // instances stay transform-only copies, never linked groups.
  // A group already inside a linked copy duplicates as a new
  // structural node of that copy (fields stripped below; sync
  // assigns fresh linkKeys and clones it into the other copies).
  const containingRoot = linkedRootOf(scene, id);
  const linkedGroup = linked && scene.nodes[id].kind === 'group'
    && !scene.nodes[id].library
    && (!containingRoot || containingRoot === id);
  if (linkedGroup) ensureLinkedIdentity(scene, id);
  const copiedIds = new Map(); // source id -> copy id
  const copiedMeshIds = new Map(); // source meshId -> fresh meshId (plain copy)
  const copying = new Set();
  const copySubtree = (sourceId) => {
    const source = scene.nodes[sourceId];
    if (!source || copying.has(sourceId)) return null;
    copying.add(sourceId);
    const copyId = allocId(scene);
    copiedIds.set(sourceId, copyId);
    // Number against every current scene name. Copies already made
    // in this subtree are in scene.nodes, so group children advance
    // through the same first-free sequence instead of colliding.
    // Linked-group internals keep their names (structure is
    // shared); only the copy root is numbered.
    const name = linkedGroup && sourceId !== id
      ? source.name
      : nextDuplicateName(
        source.name,
        Object.values(scene.nodes).map((node) => node.name),
      );
    if (source.kind === 'group') {
      scene.nodes[copyId] = {
        ...source,
        id: copyId,
        name,
        children: [],
        position: [...source.position],
        rotationDeg: [...source.rotationDeg],
        // A duplicated library instance keeps its item/variants
        // (deep-cloned so the copies diverge independently).
        ...(source.scale ? { scale: [...source.scale] } : {}),
        ...(source.library
          ? { library: JSON.parse(JSON.stringify(source.library)) }
          : {}),
      };
      scene.nodes[copyId].children = (source.children ?? [])
        .map(copySubtree).filter(Boolean);
    } else if (source.kind === 'figure') {
      scene.nodes[copyId] = normalizeFigure({
        ...source,
        id: copyId,
        name,
        position: [...source.position],
        rotationDeg: [...source.rotationDeg],
      });
    } else if (source.kind === 'reference') {
      // Plain data only (image data URL shared by reference — strings
      // are immutable, so the copy can diverge safely).
      scene.nodes[copyId] = {
        ...source,
        id: copyId,
        name,
        position: [...source.position],
        rotationDeg: [...source.rotationDeg],
        bakedPosition: [...(source.bakedPosition ?? [0, 0, 0])],
        bakedRotationDeg: [...(source.bakedRotationDeg ?? [0, 0, 0])],
        crop: source.crop ? { ...source.crop } : null,
      };
    } else {
      let meshId = source.meshId;
      if (!linked) {
        if (!copiedMeshIds.has(source.meshId)) {
          copiedMeshIds.set(source.meshId, allocMeshId(scene));
        }
        meshId = copiedMeshIds.get(source.meshId);
      }
      scene.nodes[copyId] = {
        ...source,
        id: copyId,
        name,
        // Linked: the very same mesh object. Plain: a deep copy,
        // shared only with other copies from this same duplicate.
        mesh: linked ? source.mesh : cloneMesh(source.mesh),
        meshId,
        position: [...source.position],
        rotationDeg: [...source.rotationDeg],
        ...(source.primitive
          ? { primitive: { ...source.primitive } } : {}),
      };
      if (!linked && copiedMeshIds.get(source.meshId) === meshId
        && !scene.meshes[meshId]) {
        scene.meshes[meshId] = {
          id: meshId,
          mesh: scene.nodes[copyId].mesh,
          materialId: source.materialId ?? null,
          color: source.color,
          primitive: source.primitive ? { ...source.primitive } : null,
        };
      }
    }
    return copyId;
  };
  const parentId = parentOf(scene, id);
  const copyId = copySubtree(id);
  // A copied mask/Intersection keeps modifying its target; if the
  // target was copied too, it modifies the copy instead.
  for (const newId of copiedIds.values()) {
    const copy = scene.nodes[newId];
    if (copy.kind === 'reference' || copy.kind === 'figure') continue;
    if (copy.maskFor && copiedIds.has(copy.maskFor)) {
      copy.maskFor = copiedIds.get(copy.maskFor);
    }
    if (copy.intersectFor && copiedIds.has(copy.intersectFor)) {
      copy.intersectFor = copiedIds.get(copy.intersectFor);
    }
  }
  if (!linkedGroup) {
    // Plain copies are independent; linked object/reference/figure
    // copies link by meshId only. Neither keeps group-link fields
    // (a linked subgroup duplicated inside its own copy rekeys on
    // the next sync instead — it kept the fields above because
    // linkedGroup was true for that subgroup root).
    for (const newId of copiedIds.values()) {
      if (scene.nodes[newId]) stripLinkedFields(scene.nodes[newId]);
    }
  }
  if (parentId) scene.nodes[parentId].children.push(copyId);
  else scene.roots.push(copyId);
  translateNodeWorld(scene, copyId, offset);
  syncSharedMeshes(scene);
  return copyId;
};

export const duplicateLinkedNode = (scene, id, offset = [1, 0, 1]) => (
  duplicateNode(scene, id, offset, { linked: true })
);

// --- Linked groups -------------------------------------------------------------
// Duplicate Linked on a GROUP makes a linked group instance: every
// copy root and descendant carries the same linkedGroupId, and
// corresponding descendants share a linkKey. Meshes already share
// via meshId (geometry/material edits propagate); the link adds
// STRUCTURE: add/remove/rename/reparent/reorder inside one copy
// propagates to the others on the next syncLinkedGroups (the store
// runs it after every mutation, comparing subtree signatures
// captured before the mutation to find which copy was edited).
// Per-copy: root name/transform/scale/visibility/lock/mask
// assignment. Internal transforms/names/visibility are structure
// and propagate. Deleting or ungrouping a whole copy removes just
// that copy; when one copy remains it unlinks. Make Single User
// unlinks a copy (and breaks its meshes out). Library instances
// never become linked groups (variants stay per-copy).

const allocLinkedGroupId = (scene) => {
  if (!Number.isInteger(scene.nextLinkedGroupId)
    || scene.nextLinkedGroupId < 1) scene.nextLinkedGroupId = 1;
  return `lg-${scene.nextLinkedGroupId++}`; // eslint-disable-line no-plusplus
};

const allocLinkKey = (scene) => {
  if (!Number.isInteger(scene.nextLinkKey) || scene.nextLinkKey < 1) {
    scene.nextLinkKey = 1;
  }
  return `lk-${scene.nextLinkKey++}`; // eslint-disable-line no-plusplus
};

const stripLinkedFields = (node) => {
  delete node.linkedGroupId;
  delete node.linkKey;
};

// Root of a linked copy: carries linkedGroupId and no ancestor
// carries the same id.
export const isLinkedGroupRoot = (scene, id) => {
  const node = scene.nodes[id];
  if (!node?.linkedGroupId || node.kind !== 'group') return false;
  let parentId = parentOf(scene, id);
  while (parentId) {
    if (scene.nodes[parentId]?.linkedGroupId === node.linkedGroupId) {
      return false;
    }
    parentId = parentOf(scene, parentId);
  }
  return true;
};

export const linkedGroupRoots = (scene, linkedGroupId) => (
  Object.keys(scene.nodes).filter((id) => (
    scene.nodes[id].linkedGroupId === linkedGroupId
    && isLinkedGroupRoot(scene, id)
  ))
);

// Copies in this node's linked set (itself a root), else 0.
export const linkedGroupCount = (scene, id) => {
  if (!isLinkedGroupRoot(scene, id)) return 0;
  return linkedGroupRoots(scene, scene.nodes[id].linkedGroupId).length;
};

// Outermost linked-copy root containing id (itself included), or null.
export const linkedRootOf = (scene, id) => {
  let found = null;
  let current = id;
  while (current) {
    if (isLinkedGroupRoot(scene, current)) found = current;
    current = parentOf(scene, current);
  }
  return found;
};

// Give a group subtree a linked identity (allocating a fresh
// linkedGroupId unless it already roots one). Nested linked
// identities are overwritten: the outer link owns the subtree.
const ensureLinkedIdentity = (scene, rootId) => {
  const root = scene.nodes[rootId];
  if (!root || root.kind !== 'group' || root.library) return null;
  const linkedGroupId = isLinkedGroupRoot(scene, rootId)
    ? root.linkedGroupId : allocLinkedGroupId(scene);
  const seen = new Set();
  for (const nodeId of [rootId, ...descendantsOf(scene, rootId)]) {
    const node = scene.nodes[nodeId];
    node.linkedGroupId = linkedGroupId;
    if (!node.linkKey || seen.has(node.linkKey)) {
      node.linkKey = allocLinkKey(scene);
    }
    seen.add(node.linkKey);
  }
  return linkedGroupId;
};

// Unlink one copy: strip linked fields from its subtree. Mesh
// sharing is makeSingleUser's job, not this one's.
export const unlinkLinkedGroupCopy = (scene, rootId) => {
  for (const nodeId of [rootId, ...descendantsOf(scene, rootId)]) {
    if (scene.nodes[nodeId]) stripLinkedFields(scene.nodes[nodeId]);
  }
};

const linkedSignature = (scene, rootId) => {
  const subtree = new Set([rootId, ...descendantsOf(scene, rootId)]);
  const targetRef = (targetId) => {
    if (!targetId) return null;
    return subtree.has(targetId)
      ? `key:${scene.nodes[targetId]?.linkKey ?? targetId}` : targetId;
  };
  const sig = (id, isRoot) => {
    const node = scene.nodes[id];
    if (!node) return null;
    const base = {
      k: node.linkKey ?? null,
      kind: node.kind,
      children: node.kind === 'group'
        ? (node.children ?? []).map((child) => sig(child, false)) : undefined,
    };
    if (isRoot) return base; // root name/transform/etc are per-copy
    return {
      ...base,
      name: node.name,
      position: node.position,
      rotationDeg: node.rotationDeg,
      scale: node.scale ?? null,
      visibility: node.visibility,
      locked: node.locked === true,
      maskFor: targetRef(node.maskFor),
      intersectFor: targetRef(node.intersectFor),
      meshId: node.meshId ?? null,
      materialId: node.materialId ?? null,
      color: node.color ?? null,
      primitive: node.primitive ?? null,
      variant: node.variant ?? null,
      height: node.height ?? null,
      width: node.width ?? null,
      aspect: node.aspect ?? null,
      opacity: node.opacity ?? null,
      depth: node.depth ?? null,
      side: node.side ?? null,
      flipH: node.flipH ?? null,
      flipV: node.flipV ?? null,
      crop: node.crop ?? null,
      libraryVariant: node.library?.variantId ?? null,
      libraryItem: node.library?.itemId ?? null,
    };
  };
  return JSON.stringify(sig(rootId, true));
};

// Snapshot every linked copy's structure signature before a
// mutation so syncLinkedGroups can tell which copy was edited.
export const captureLinkedGroupState = (scene) => {
  const state = new Map();
  for (const id of Object.keys(scene.nodes ?? {})) {
    if (isLinkedGroupRoot(scene, id)) {
      state.set(id, {
        linkedGroupId: scene.nodes[id].linkedGroupId,
        signature: linkedSignature(scene, id),
      });
    }
  }
  return state;
};

const ROOT_PRESERVED = new Set([
  'id', 'children', 'name', 'position', 'rotationDeg', 'scale',
  'visibility', 'visible', 'locked', 'maskFor', 'intersectFor',
]);

const propagateLinkedStructure = (scene, sourceRootId, targetRootId) => {
  const sourceIds = [sourceRootId, ...descendantsOf(scene, sourceRootId)];
  const sourceByKey = new Map(
    sourceIds.map((id) => [scene.nodes[id].linkKey, scene.nodes[id]]),
  );
  const sourceKeyById = new Map(
    sourceIds.map((id) => [id, scene.nodes[id].linkKey]),
  );
  const targetByKey = new Map();
  for (const id of [targetRootId, ...descendantsOf(scene, targetRootId)]) {
    const node = scene.nodes[id];
    if (node.linkKey && !targetByKey.has(node.linkKey)) {
      targetByKey.set(node.linkKey, node);
    }
  }
  // Remove counterparts the source no longer has.
  for (const id of descendantsOf(scene, targetRootId)) {
    const node = scene.nodes[id];
    if (!node) continue;
    if (!sourceByKey.has(node.linkKey)
      || targetByKey.get(node.linkKey) !== node) {
      detachNode(scene, id);
      delete scene.nodes[id];
    }
  }
  // Create/update counterparts.
  const targetIdByKey = new Map();
  for (const [linkKey, source] of sourceByKey) {
    let target = targetByKey.get(linkKey);
    if (target && target.kind !== source.kind && target.id !== targetRootId) {
      detachNode(scene, target.id);
      delete scene.nodes[target.id];
      target = null;
    }
    if (!target) {
      target = { id: allocId(scene), kind: source.kind, children: [] };
      scene.nodes[target.id] = target;
    }
    const isRoot = target.id === targetRootId;
    const preserved = isRoot ? ROOT_PRESERVED : new Set(['id', 'children']);
    for (const key of Object.keys(target)) {
      if (!preserved.has(key) && !(key in source)) delete target[key];
    }
    for (const [key, value] of Object.entries(source)) {
      if (preserved.has(key)) continue;
      if (key === 'mesh') target.mesh = value; // shared reference
      else if (key === 'maskFor' || key === 'intersectFor') {
        // Remapped below, once every counterpart id exists.
        target[key] = value;
      } else {
        target[key] = value === undefined
          ? undefined : JSON.parse(JSON.stringify(value));
      }
    }
    targetIdByKey.set(linkKey, target.id);
  }
  // Children + internal modifier targets, by linkKey.
  for (const [linkKey, source] of sourceByKey) {
    const target = scene.nodes[targetIdByKey.get(linkKey)];
    if (source.kind === 'group') {
      target.children = (source.children ?? [])
        .map((childId) => targetIdByKey.get(sourceKeyById.get(childId)))
        .filter(Boolean);
    }
    if (target.id !== targetRootId) {
      for (const field of ['maskFor', 'intersectFor']) {
        const wanted = source[field];
        target[field] = wanted && sourceKeyById.has(wanted)
          ? targetIdByKey.get(sourceKeyById.get(wanted)) : (wanted ?? null);
      }
    }
  }
};

// Reconcile linked groups after a mutation. `before` is a
// captureLinkedGroupState snapshot; without one (import) copies
// are left as stored. Returns the number of copies updated.
export const syncLinkedGroups = (scene, before = null) => {
  // Advance allocators past imported ids.
  for (const node of Object.values(scene.nodes)) {
    const lg = /^lg-(\d+)$/.exec(node.linkedGroupId ?? '');
    if (lg) {
      scene.nextLinkedGroupId = Math.max(
        scene.nextLinkedGroupId ?? 1, Number(lg[1]) + 1,
      );
    }
    const lk = /^lk-(\d+)$/.exec(node.linkKey ?? '');
    if (lk) {
      scene.nextLinkKey = Math.max(scene.nextLinkKey ?? 1, Number(lk[1]) + 1);
    }
  }
  const rootsByGroup = new Map();
  for (const id of Object.keys(scene.nodes)) {
    if (!isLinkedGroupRoot(scene, id)) continue;
    const lgId = scene.nodes[id].linkedGroupId;
    if (!rootsByGroup.has(lgId)) rootsByGroup.set(lgId, []);
    rootsByGroup.get(lgId).push(id);
  }
  // Orphans: linked fields on nodes under no root of their group
  // (moved out of a copy) strip — they left the link.
  const covered = new Set();
  for (const roots of rootsByGroup.values()) {
    for (const rootId of roots) {
      covered.add(rootId);
      descendantsOf(scene, rootId).forEach((id) => covered.add(id));
    }
  }
  for (const node of Object.values(scene.nodes)) {
    if (node.linkedGroupId && !covered.has(node.id)) {
      stripLinkedFields(node);
    }
  }
  if (!before) return 0;
  let updated = 0;
  for (const [lgId, roots] of rootsByGroup) {
    const beforeRoots = [...before.entries()]
      .filter(([, entry]) => entry.linkedGroupId === lgId)
      .map(([rootId]) => rootId);
    if (roots.length < 2) {
      // Last copy standing after a deletion/ungroup unlinks.
      if (beforeRoots.length >= 2 && roots.length === 1) {
        unlinkLinkedGroupCopy(scene, roots[0]);
      }
      continue;
    }
    const changed = roots.filter((rootId) => before.has(rootId)
      && before.get(rootId).signature !== linkedSignature(scene, rootId));
    if (!changed.length) continue;
    const sourceRootId = changed[0];
    // New/moved-in nodes in the edited copy join the link;
    // duplicated linkKeys (linked-duplicated subgroup) rekey.
    ensureLinkedIdentity(scene, sourceRootId);
    for (const rootId of roots) {
      if (rootId === sourceRootId) continue;
      propagateLinkedStructure(scene, sourceRootId, rootId);
      updated += 1;
    }
  }
  return updated;
};

export const deleteNode = (scene, id) => {
  repairSceneHierarchy(scene);
  if (!scene.nodes[id]) return;
  const gone = [id, ...descendantsOf(scene, id)];
  for (const descendant of gone) detachNode(scene, descendant);
  for (const descendant of gone) delete scene.nodes[descendant];
  clearMasksPointingAt(scene, gone);
  // Surviving instances keep the shared mesh; the library entry
  // prunes only when the last instance goes.
  syncSharedMeshes(scene);
};

// --- Baking masks and Intersections -------------------------------------------
// Baking makes a modifier permanent: each target object's mesh is
// replaced in place by the boolean result (target-minus-mask, or
// target-inside-Intersection; computed in world space, welded back
// into shared-vertex topology, transformed back into the target's
// local space so id/name/color/transform/group survive), then the
// modifier node is removed. Other modifiers on the same target stay
// live. A mask that cuts nothing (or an Intersection volume that
// already contains the whole target) just goes away with the target
// untouched (no needless triangulation); a result with no volume
// left (mask swallowed it, or Intersection missed it entirely)
// removes that target too — the resulting object is gone, which is
// the logical bake, and undo restores everything.

export const meshInWorld = (scene, id) => {
  const node = scene.nodes[id];
  const matrix = worldMatrix(scene, id);
  return {
    vertices: node.mesh.vertices.map((v) => transformPoint(matrix, v)),
    faces: node.mesh.faces,
    faceMaterials: node.mesh.faces.map(
      (_, index) => node.mesh.faceMaterials?.[index] ?? null,
    ),
    faceTextures: normalizeFaceTextures(node.mesh),
  };
};

// Split a mesh into its closed shells: face components connected
// through manifold edges (exactly two faces). Edges shared by
// more faces — where Merge & Weld joined overlapping solids and
// welded their coincident vertices, so two shells share an edge
// and four faces meet there — do not connect components, which
// is what lets the original shells come apart again. Every
// component must itself be a closed, consistently wound solid
// (each of its edges used twice, opposite directions, nonzero
// volume); otherwise null (open/non-manifold soup we cannot
// clean). Shells share the vertex array; faceMaterials ride
// along per face.
const splitSolidShells = (mesh) => {
  if (!mesh?.vertices?.length || !mesh?.faces?.length) return null;
  const edgeUses = new Map();
  for (let faceIndex = 0; faceIndex < mesh.faces.length; faceIndex += 1) {
    const face = mesh.faces[faceIndex];
    if (!Array.isArray(face) || face.length < 3
      || new Set(face).size !== face.length
      || face.some((vi) => !Number.isInteger(vi)
        || vi < 0 || vi >= mesh.vertices.length)) return null;
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!edgeUses.has(key)) edgeUses.set(key, []);
      edgeUses.get(key).push({ face: faceIndex, forward: a < b });
    });
  }
  const adjacency = mesh.faces.map(() => new Set());
  for (const uses of edgeUses.values()) {
    if (uses.length !== 2) continue;
    adjacency[uses[0].face].add(uses[1].face);
    adjacency[uses[1].face].add(uses[0].face);
  }
  const seen = new Set();
  const shells = [];
  for (let start = 0; start < mesh.faces.length; start += 1) {
    if (seen.has(start)) continue;
    const faceIndices = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const faceIndex = queue.pop();
      faceIndices.push(faceIndex);
      for (const next of adjacency[faceIndex]) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    // The component alone must be closed: counting only its own
    // faces, every edge is used exactly twice in opposite
    // directions (a shared edge contributes its two faces from
    // this shell; the other shell's pair is counted there).
    const ownUses = new Map();
    for (const faceIndex of faceIndices) {
      const face = mesh.faces[faceIndex];
      face.forEach((a, i) => {
        const b = face[(i + 1) % face.length];
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (!ownUses.has(key)) ownUses.set(key, []);
        ownUses.get(key).push(a < b);
      });
    }
    for (const uses of ownUses.values()) {
      if (uses.length !== 2 || uses[0] === uses[1]) return null;
    }
    const faces = faceIndices.map((index) => mesh.faces[index]);
    if (Math.abs(signedVolume({ vertices: mesh.vertices, faces })) <= 1e-9) {
      return null;
    }
    shells.push({
      vertices: mesh.vertices,
      faces,
      faceMaterials: faceIndices.map(
        (index) => mesh.faceMaterials?.[index] ?? null,
      ),
      faceTextures: faceIndices.map(
        (index) => cloneFaceTexture(mesh.faceTextures?.[index]),
      ),
    });
  }
  return shells;
};

// A joined object whose shells overlap (Merge & Weld of
// intersecting solids) is not one solid: its signed volume
// double-counts the overlaps, BSP subtraction treats the soup's
// inside/outside by winding parity, and comparing the result
// volume against that signed volume can read a real cut as "no
// intersection" (the cut result can even measure larger).
// Clean such a mesh before boolean work: split it back into
// shells and union them into one watertight solid with the
// internal faces resolved. Returns the cleaned mesh, or null
// when no cleaning is needed (already one clean shell) or
// possible (open soup, or the union result does not validate —
// the caller then falls back to the mesh as-is). A single shell
// that intersects itself cannot be split into its originals;
// self-union is attempted and adopted only if it validates.
const cleanSolidMesh = (mesh) => {
  const shells = splitSolidShells(mesh);
  if (!shells) return null;
  let inputs = shells;
  if (shells.length === 1) {
    // shellSelfIntersects / analyzeSolidMesh are defined with
    // the Union code below; bake runs after module load, so the
    // references resolve by call time.
    const allFaces = mesh.faces.map((_, index) => index);
    if (!shellSelfIntersects(mesh, allFaces)) return null;
    inputs = [mesh, mesh];
  }
  let result;
  try {
    result = unionMeshes(inputs);
  } catch {
    return null; // too complex to clean; caller falls back as-is
  }
  if (!result.triangles.length || Math.abs(result.volume) <= 1e-9) {
    return null;
  }
  const welded = meshFromTriangles(result.triangles);
  if (!analyzeSolidMesh(welded).ok) return null;
  const volume = Math.abs(signedVolume(welded));
  if (volume <= 1e-9
    || Math.abs(volume - Math.abs(result.volume))
      > Math.max(1e-9, volume * 1e-6)) return null;
  return welded;
};

// Shared core: bake modifier nodes `modifierIds` (objects or
// groups; mode 'mask' subtracts, mode 'intersection' keeps only
// the inside) into every object under `targetId` (the object
// itself, or each descendant object of a group; modifier volume
// objects themselves are never targets). A group modifier expands
// to its descendant volumes: masks subtract each, an Intersection
// group keeps the inside of their union (one set per modifier).
// Returns a summary, or null when there is nothing valid to bake.
const bakeMasksInto = (scene, modifierIds, targetId, mode = 'mask') => {
  const target = scene.nodes[targetId];
  const modifiers = (modifierIds ?? []).filter((id) => {
    const assignment = ownBooleanAssignment(scene, id);
    return assignment && assignment.kind === mode
      && assignment.targetId === targetId;
  });
  if (!target || target.kind === 'reference' || target.kind === 'figure'
    || !modifiers.length) return null;
  const volumeSets = modifiers
    .map((id) => modifierVolumeObjectIds(scene, id))
    .filter((set) => set.length);
  const masks = volumeSets.flat();
  if (!masks.length) return null;
  const maskSet = new Set(masks);
  const targetObjectIds = (target.kind === 'object'
    ? [targetId]
    : descendantsOf(scene, targetId)
      .filter((id) => scene.nodes[id]?.kind === 'object'))
    .filter((id) => !maskSet.has(id));
  // Baking rewrites the target's mesh in its own local space, so
  // a shared target breaks its link first (siblings keep the
  // original mesh). A shared mask needs nothing: only this mask
  // node is removed, its instances keep the mesh.
  const madeSingleUser = [];
  for (const id of targetObjectIds) {
    if (isInstance(scene, id)) {
      makeSingleUser(scene, id);
      madeSingleUser.push(scene.nodes[id].name);
    }
  }
  // Volumes get the same shell cleaning as targets: a joined,
  // self-overlapping volume must act as the solid it looks like,
  // not as winding-parity soup. Intersection sets stay grouped
  // (union within a modifier, narrowing across modifiers).
  const worldMeshOf = (id) => {
    const world = meshInWorld(scene, id);
    return cleanSolidMesh(world) ?? world;
  };
  const maskWorldMeshes = masks.map(worldMeshOf);
  const intersectionWorldSets = volumeSets
    .map((set) => set.map(worldMeshOf));

  // Compute every cut before mutating, so deleting a swallowed
  // target (or a mask inside the target group) can't disturb the
  // remaining computations. A target made of overlapping joined
  // shells is cleaned (self-unioned) first and measured against
  // the cleaned volume — its raw signed volume double-counts
  // the overlaps and misreads real cuts as no-intersection.
  // The cleaned mesh only replaces the target when a cut
  // actually bakes; an untouched target keeps its exact mesh.
  const cleanedIds = [];
  const plans = targetObjectIds.map((id) => {
    const world = meshInWorld(scene, id);
    const cleaned = cleanSolidMesh(world);
    if (cleaned) cleanedIds.push(id);
    const effective = cleaned ?? world;
    const originalVolume = Math.abs(signedVolume(effective));
    const result = mode === 'intersection'
      ? intersectMeshes(effective, intersectionWorldSets)
      : subtractMeshes(effective, maskWorldMeshes);
    const tolerance = Math.max(1e-9, originalVolume * 1e-7);
    let outcome = 'baked';
    if (!result.triangles.length || result.volume <= tolerance) {
      outcome = 'swallowed'; // nothing of the target remains
    } else if (result.volume >= originalVolume - tolerance) {
      // Mask missed/touched, or Intersection already contains all.
      outcome = 'untouched';
    }
    return { id, outcome, result };
  });

  const bakedIds = [];
  const swallowedIds = [];
  const untouchedIds = [];
  for (const plan of plans) {
    if (plan.outcome === 'untouched') {
      untouchedIds.push(plan.id);
    } else if (plan.outcome === 'swallowed') {
      swallowedIds.push(plan.id);
    } else {
      const welded = meshFromTriangles(plan.result.triangles);
      const inverse = invert(worldMatrix(scene, plan.id));
      const mesh = {
        vertices: welded.vertices.map((v) => transformPoint(inverse, v)),
        faces: welded.faces,
        faceMaterials: welded.faceMaterials,
        faceTextures: normalizeFaceTextures(welded),
      };
      // Rigid transforms preserve winding; flip defensively so a
      // closed baked solid always winds outward.
      if (signedVolume(mesh) < -1e-9) {
        mesh.faces = mesh.faces.map((face) => [...face].reverse());
      }
      scene.nodes[plan.id].mesh = mesh;
      bakedIds.push(plan.id);
    }
  }
  // Swallowed targets go first (this also clears assignments
  // pointing at them), then the baked modifier nodes themselves
  // (a group modifier goes with its whole subtree).
  for (const id of swallowedIds) {
    if (scene.nodes[id]) deleteNode(scene, id);
  }
  const removedMaskIds = modifiers.filter((id) => scene.nodes[id]);
  for (const id of removedMaskIds) deleteNode(scene, id);

  const outcome = bakedIds.length
    ? 'baked'
    : swallowedIds.length
      ? (mode === 'intersection' ? 'empty' : 'swallowed')
      : (mode === 'intersection' ? 'contained' : 'no-intersection');
  return {
    targetId,
    mode,
    maskIds: removedMaskIds,
    modifierIds: removedMaskIds,
    intersectionIds: mode === 'intersection' ? removedMaskIds : [],
    bakedIds,
    swallowedIds,
    untouchedIds,
    cleanedIds,
    outcome,
    madeSingleUser,
  };
};

// Bake one mask (object, group, or a volume object inside a mask
// group — the governing modifier bakes) into its target. Null
// when `maskId` isn't part of a mask.
export const bakeMask = (scene, maskId) => {
  const assignment = booleanAssignmentFor(scene, maskId);
  if (assignment?.kind !== 'mask') return null;
  return bakeMasksInto(
    scene, [assignment.modifierId], assignment.targetId,
  );
};

// Bake every mask directly targeting `targetId` (object or group)
// at once. Masks targeting an ancestor group are not included —
// they also cut siblings outside this target. Null when none apply.
export const bakeAllMasks = (scene, targetId) => {
  const maskIds = Object.values(scene.nodes)
    .filter((node) => node.kind !== 'reference' && node.kind !== 'figure'
      && node.maskFor === targetId)
    .map((node) => node.id);
  if (!maskIds.length) return null;
  return bakeMasksInto(scene, maskIds, targetId);
};

// Bake one Intersection volume (object, group, or a volume object
// inside an Intersection group) into its target: the target keeps
// only the part inside the volume, permanently. Null when
// `intersectionId` isn't part of an Intersection volume.
export const bakeIntersection = (scene, intersectionId) => {
  const assignment = booleanAssignmentFor(scene, intersectionId);
  if (assignment?.kind !== 'intersection') return null;
  return bakeMasksInto(
    scene, [assignment.modifierId], assignment.targetId,
    'intersection',
  );
};

// Bake every Intersection volume directly targeting `targetId` at
// once (target ∩ A ∩ B …; a group volume keeps its union).
// Ancestor-group volumes excluded, like bakeAllMasks. Null when
// none apply.
export const bakeAllIntersections = (scene, targetId) => {
  const ids = Object.values(scene.nodes)
    .filter((node) => node.kind !== 'reference' && node.kind !== 'figure'
      && node.intersectFor === targetId)
    .map((node) => node.id);
  if (!ids.length) return null;
  return bakeMasksInto(scene, ids, targetId, 'intersection');
};

// --- Merge & weld -------------------------------------------------------------
// Join selected objects into one mesh and weld coincident
// vertices (the traditional Join + Merge by Distance): two open
// shells placed back-to-back, boundary loops coincident, become a
// single watertight object; two solids pressed face-to-face lose
// their internal coincident faces. Groups expand to their
// descendant objects; reference planes are skipped (reported).
// The first object keeps its id/name/default material/transform/
// parent — the other geometry is baked world -> its local space,
// face materials preserved (a face inheriting its old object's
// default gets that material pinned explicitly, since null would
// now mean the kept object's default). A single selected object
// just welds in place (cleanup). Mask rules: external masks
// pointing at a merged-away object (or a group emptied by the
// merge) retarget to the merged object; the merged objects' own
// mask assignment survives only when every one of them masked the
// same external target (the union is then that mask), otherwise
// it is cleared and counted. Returns a summary, or null when the
// selection holds no object (scene untouched). `changed` is false
// for a single object with nothing to weld or remove.
// Shared tail of Merge & Weld and Boolean Union: the kept object
// (objectIds[0], its mesh already replaced by the caller) absorbs
// the rest — merged-away nodes removed, groups emptied by the
// removal deleted up the ancestor chain, mask assignments
// retargeted/cleared by the rules above. Fills summary's
// removedGroupIds / clearedMaskIds / retargetedMaskIds.
const absorbObjects = (scene, ids, objectIds, summary) => {
  const [keepId, ...otherIds] = objectIds;
  const keep = scene.nodes[keepId];
  // Mask/Intersection assignment of the absorbed set, decided
  // before removal: preserved only when unanimous on one external
  // target (the merged/unioned volume is then that modifier).
  const ownTargets = new Set(objectIds.map((id) => scene.nodes[id].maskFor));
  const unanimousTarget = ownTargets.size === 1
    ? [...ownTargets][0] : undefined;
  const ownIntersectTargets = new Set(
    objectIds.map((id) => scene.nodes[id].intersectFor ?? null),
  );
  const unanimousIntersectTarget = ownIntersectTargets.size === 1
    ? [...ownIntersectTargets][0] : undefined;
  summary.clearedIntersectionIds ??= [];
  summary.retargetedIntersectionIds ??= [];
  const removedSet = new Set(otherIds);
  // Remove absorbed nodes by hand rather than deleteNode: its
  // mask clearing would lose assignments this absorb retargets.
  const removeNodeOnly = (id) => {
    detachNode(scene, id);
    delete scene.nodes[id];
  };
  // Only groups this absorb could empty are candidates for
  // removal (ancestors of absorbed objects, selected groups) — a
  // pre-existing empty group elsewhere is not ours to delete.
  const candidateGroupIds = new Set();
  for (const id of [...otherIds, ...(ids ?? [])]) {
    if (scene.nodes[id]?.kind === 'group') candidateGroupIds.add(id);
    ancestorsOf(scene, id).forEach((ancestor) => candidateGroupIds.add(ancestor));
  }
  for (const id of otherIds) {
    if (scene.nodes[id]) removeNodeOnly(id);
  }
  // Groups emptied by the absorb (a selected group whose objects
  // all merged into a kept object elsewhere, say) go too, up the
  // ancestor chain; a group still holding the kept object or a
  // reference plane stays.
  let emptied = true;
  while (emptied) {
    emptied = false;
    for (const id of candidateGroupIds) {
      const node = scene.nodes[id];
      if (node?.kind === 'group' && !node.children.length) {
        summary.removedGroupIds.push(id);
        candidateGroupIds.delete(id);
        removeNodeOnly(id);
        emptied = true;
      }
    }
  }
  const goneTargets = new Set([
    ...removedSet, ...summary.removedGroupIds,
  ]);

  // The kept object's own mask/Intersection assignment (never both).
  if (unanimousTarget && !goneTargets.has(unanimousTarget)
    && unanimousTarget !== keepId && scene.nodes[unanimousTarget]) {
    keep.maskFor = unanimousTarget;
    keep.intersectFor = null;
  } else if (unanimousIntersectTarget
    && !goneTargets.has(unanimousIntersectTarget)
    && unanimousIntersectTarget !== keepId
    && scene.nodes[unanimousIntersectTarget]) {
    keep.maskFor = null;
    keep.intersectFor = unanimousIntersectTarget;
  } else {
    if ([...ownTargets].some(Boolean)) summary.clearedMaskIds.push(keepId);
    if ([...ownIntersectTargets].some(Boolean)) {
      summary.clearedIntersectionIds.push(keepId);
    }
    keep.maskFor = null;
    keep.intersectFor = null;
  }
  // External modifiers that pointed at absorbed geometry now point
  // at the kept object, which contains that geometry.
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'reference' || node.kind === 'figure'
      || node.id === keepId) continue;
    if (node.maskFor && goneTargets.has(node.maskFor)) {
      node.maskFor = keepId;
      summary.retargetedMaskIds.push(node.id);
    } else if (node.maskFor && !scene.nodes[node.maskFor]) {
      node.maskFor = null;
    }
    if (node.intersectFor && goneTargets.has(node.intersectFor)) {
      node.intersectFor = keepId;
      summary.retargetedIntersectionIds.push(node.id);
    } else if (node.intersectFor && !scene.nodes[node.intersectFor]) {
      node.intersectFor = null;
    }
  }
  // Absorbed instances leave their sets; prune the mesh library.
  syncSharedMeshes(scene);
  return summary;
};

export const mergeAndWeld = (scene, ids, epsilon = WELD_EPSILON) => {
  repairSceneHierarchy(scene);
  const objectIds = activeVertexObjectIds(scene, ids ?? []);
  if (!objectIds.length) return null;
  ensureSceneMaterials(scene);
  const [keepId, ...otherIds] = objectIds;
  const keep = scene.nodes[keepId];
  const skippedIds = (ids ?? []).filter((id) => {
    const node = scene.nodes[id];
    return node && (node.kind === 'reference' || node.kind === 'figure');
  });

  // Concatenate every mesh in the kept object's local space.
  const keepInverse = invert(worldMatrix(scene, keepId));
  const vertices = [];
  const faces = [];
  const faceMaterials = [];
  const faceTextures = [];
  for (const id of objectIds) {
    const node = scene.nodes[id];
    const toKeepLocal = id === keepId
      ? null
      : multiply(keepInverse, worldMatrix(scene, id));
    const offset = vertices.length;
    for (const vertex of node.mesh.vertices) {
      vertices.push(toKeepLocal
        ? transformPoint(toKeepLocal, vertex)
        : [...vertex]);
    }
    node.mesh.faces.forEach((face, index) => {
      faces.push(face.map((vi) => vi + offset));
      const override = node.mesh.faceMaterials?.[index] ?? null;
      faceMaterials.push(id === keepId
        ? override
        : (override ?? node.materialId ?? null));
      faceTextures.push(cloneFaceTexture(node.mesh.faceTextures?.[index]));
    });
  }
  const welded = weldMesh(
    { vertices, faces, faceMaterials, faceTextures }, epsilon,
  );
  const changed = otherIds.length > 0
    || welded.weldedVertices > 0
    || welded.removedFaces > 0
    || welded.prunedVertices > 0;
  const summary = {
    id: keepId,
    name: keep.name,
    mergedObjects: objectIds.length,
    removedIds: otherIds,
    skippedIds,
    removedGroupIds: [],
    clearedMaskIds: [],
    retargetedMaskIds: [],
    clearedIntersectionIds: [],
    retargetedIntersectionIds: [],
    changed,
    weldedVertices: welded.weldedVertices,
    removedFaces: welded.removedFaces,
    removedDegenerateFaces: welded.removedDegenerateFaces,
    removedDuplicateFaces: welded.removedDuplicateFaces,
    prunedVertices: welded.prunedVertices,
  };
  if (!changed) return summary;

  // The kept object absorbs the others into its mesh; if it is an
  // instance, break its link first so siblings keep the original.
  // Merged-away instances simply leave their set.
  summary.madeSingleUser = [];
  if (isInstance(scene, keepId)) {
    makeSingleUser(scene, keepId);
    summary.madeSingleUser.push(keep.name);
  }

  keep.mesh = welded.mesh;
  return absorbObjects(scene, ids, objectIds, summary);
};

// --- Boolean Union ------------------------------------------------------------
// Union selected objects/groups into one solid (Model/Edit menu +
// inspector): sequential BSP union (src/model/csg.js) in world
// space, welded back into shared-vertex topology in the first
// object's local space, so its id/name/default material/transform/
// parent survive and the others are absorbed (absorbObjects mask/
// group rules, shared with Merge & Weld). Internal faces where
// solids overlap or one contains another drop out; the surviving
// surface meets along new intersection edges. Disjoint solids
// become separate shells of the one result object. Faces come out
// triangulated, like a mask bake. Face materials carry per source
// face: the kept object's inheriting faces stay null (its
// default), absorbed objects' inheriting faces pin their own
// default explicitly.
//
// A single selected object self-cleans when it holds several
// intersecting shells — e.g. three overlapping objects previously
// joined with Merge & Weld, whose shells are still separate
// face-connected components. Each shell is unioned in turn. A
// single shell that intersects itself cannot be split back into
// its originals, so that is refused with the reason, as are open
// (boundary-edge) and non-manifold meshes: Union needs closed
// solids. Refusals and no-ops leave the scene untouched; the
// result is computed and validated before anything mutates.

const vecSub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vecDot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vecCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// Validate a mesh as closed solid shell(s) and split it into
// face-connected components (shells). Returns { ok, components:
// [{ faceIndices, volume, bounds }] } or { ok: false, kind,
// detail } with kind 'open' | 'non-manifold' | 'degenerate'.
const analyzeSolidMesh = (mesh) => {
  if (!mesh || !Array.isArray(mesh.vertices) || !Array.isArray(mesh.faces)
    || !mesh.faces.length) {
    return { ok: false, kind: 'degenerate', detail: 'empty mesh' };
  }
  const edgeFaces = new Map(); // "a:b" (a<b) -> [{ face, forward }]
  const adjacency = mesh.faces.map(() => new Set());
  for (let faceIndex = 0; faceIndex < mesh.faces.length; faceIndex += 1) {
    const face = mesh.faces[faceIndex];
    if (!Array.isArray(face) || face.length < 3
      || new Set(face).size !== face.length
      || face.some((vi) => !Number.isInteger(vi)
        || vi < 0 || vi >= mesh.vertices.length
        || !Array.isArray(mesh.vertices[vi])
        || mesh.vertices[vi].some((c) => !Number.isFinite(c)))) {
      return { ok: false, kind: 'degenerate', detail: 'invalid face' };
    }
    // Newell normal magnitude is twice the face area.
    const normal = [0, 0, 0];
    face.forEach((vi, i) => {
      const p = mesh.vertices[vi];
      const q = mesh.vertices[face[(i + 1) % face.length]];
      normal[0] += (p[1] - q[1]) * (p[2] + q[2]);
      normal[1] += (p[2] - q[2]) * (p[0] + q[0]);
      normal[2] += (p[0] - q[0]) * (p[1] + q[1]);
    });
    if (Math.hypot(...normal) <= 1e-12) {
      return { ok: false, kind: 'degenerate', detail: 'zero-area face' };
    }
    face.forEach((a, i) => {
      const b = face[(i + 1) % face.length];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (!edgeFaces.has(key)) edgeFaces.set(key, []);
      edgeFaces.get(key).push({ face: faceIndex, forward: a < b });
    });
  }
  for (const uses of edgeFaces.values()) {
    if (uses.length === 1) {
      return { ok: false, kind: 'open', detail: 'boundary edges' };
    }
    if (uses.length > 2) {
      return {
        ok: false,
        kind: 'non-manifold',
        detail: `an edge shared by ${uses.length} faces`,
      };
    }
    if (uses[0].forward === uses[1].forward) {
      return {
        ok: false,
        kind: 'non-manifold',
        detail: 'inconsistent face winding',
      };
    }
    adjacency[uses[0].face].add(uses[1].face);
    adjacency[uses[1].face].add(uses[0].face);
  }
  const seen = new Set();
  const components = [];
  for (let start = 0; start < mesh.faces.length; start += 1) {
    if (seen.has(start)) continue;
    const faceIndices = [];
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const faceIndex = queue.pop();
      faceIndices.push(faceIndex);
      for (const next of adjacency[faceIndex]) {
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
    const faces = faceIndices.map((index) => mesh.faces[index]);
    const volume = signedVolume({ vertices: mesh.vertices, faces });
    if (Math.abs(volume) <= 1e-9) {
      return { ok: false, kind: 'degenerate', detail: 'zero-volume shell' };
    }
    const bounds = {
      min: [Infinity, Infinity, Infinity],
      max: [-Infinity, -Infinity, -Infinity],
    };
    for (const face of faces) {
      for (const vi of face) {
        mesh.vertices[vi].forEach((c, axis) => {
          bounds.min[axis] = Math.min(bounds.min[axis], c);
          bounds.max[axis] = Math.max(bounds.max[axis], c);
        });
      }
    }
    components.push({ faceIndices, volume, bounds });
  }
  return { ok: true, components };
};

// Triangle-triangle intersection (separating-axis test, touching
// counts) for the self-intersection check below. Coplanar pairs
// fall back to a 2D separating-axis test in the dominant plane.
const trianglesIntersect = (a, b) => {
  const separated = (pointsA, pointsB, axis) => {
    if (vecDot(axis, axis) <= 1e-24) return false;
    const project = (points) => points.map((p) => vecDot(p, axis));
    const projA = project(pointsA);
    const projB = project(pointsB);
    return Math.max(...projA) < Math.min(...projB) - 1e-9
      || Math.max(...projB) < Math.min(...projA) - 1e-9;
  };
  const edgesOfTri = (tri) => [0, 1, 2].map(
    (i) => vecSub(tri[(i + 1) % 3], tri[i]),
  );
  const edgesA = edgesOfTri(a.points);
  const edgesB = edgesOfTri(b.points);
  const axes = [a.normal, b.normal];
  for (const edgeA of edgesA) {
    for (const edgeB of edgesB) axes.push(vecCross(edgeA, edgeB));
  }
  if (axes.some((axis) => separated(a.points, b.points, axis))) return false;
  const parallel = Math.hypot(...vecCross(a.normal, b.normal))
    <= 1e-9 * Math.hypot(...a.normal) * Math.hypot(...b.normal);
  const coplanar = parallel
    && Math.abs(vecDot(a.normal, vecSub(b.points[0], a.points[0])))
      <= 1e-9 * Math.hypot(...a.normal);
  if (!coplanar) return true;
  const drop = a.normal.indexOf(
    a.normal.reduce((best, c) => (Math.abs(c) > Math.abs(best) ? c : best), 0),
  );
  const flat = (tri) => tri.points.map(
    (p) => p.filter((_, axis) => axis !== drop),
  );
  const flatA = flat(a);
  const flatB = flat(b);
  const flatEdges = [flatA, flatB].flatMap((points) => [0, 1, 2].map((i) => {
    const edge = [
      points[(i + 1) % 3][0] - points[i][0],
      points[(i + 1) % 3][1] - points[i][1],
    ];
    return [-edge[1], edge[0], 0];
  }));
  const lift = (points) => points.map((p) => [p[0], p[1], 0]);
  return !flatEdges.some(
    (axis) => separated(lift(flatA), lift(flatB), axis),
  );
};

// Does one shell's surface pass through itself? Triangle pairs
// sharing a vertex are neighbours, not intersections (a face
// crossing another face it shares only a corner with slips past —
// the joined-shells case this guards is separate components, and
// those union cleanly). Sweep on x bounds keeps pair tests local.
const shellSelfIntersects = (mesh, faceIndices) => {
  const triangles = [];
  for (const faceIndex of faceIndices) {
    const face = mesh.faces[faceIndex];
    for (const ids of triangulateFace(mesh, face)) {
      const points = ids.map((vi) => mesh.vertices[vi]);
      triangles.push({
        ids: new Set(ids),
        points,
        normal: vecCross(
          vecSub(points[1], points[0]), vecSub(points[2], points[0]),
        ),
        min: [0, 1, 2].map((axis) => Math.min(...points.map((p) => p[axis]))),
        max: [0, 1, 2].map((axis) => Math.max(...points.map((p) => p[axis]))),
      });
    }
  }
  const sorted = triangles.sort((a, b) => a.min[0] - b.min[0]);
  let active = [];
  for (const tri of sorted) {
    active = active.filter((other) => other.max[0] >= tri.min[0] - 1e-9);
    for (const other of active) {
      if ([1, 2].some((axis) => other.max[axis] < tri.min[axis] - 1e-9
        || tri.max[axis] < other.min[axis] - 1e-9)) continue;
      if ([...tri.ids].some((id) => other.ids.has(id))) continue;
      if (trianglesIntersect(tri, other)) return true;
    }
    active.push(tri);
  }
  return false;
};

// Object ids a Union would consume: selected objects plus group
// descendants, in selection order, duplicates removed. Unlike
// activeVertexObjectIds, Ghost/Off objects count — the selection
// was explicit (outliner), so their geometry unions too.
export const unionObjectIds = (scene, ids) => {
  const objectIds = [];
  const visited = new Set();
  const visit = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const node = scene.nodes[id];
    if (!node) return;
    if (node.kind === 'object') {
      if (!objectIds.includes(id)) objectIds.push(id);
    } else if (node.kind === 'group') {
      (node.children ?? []).forEach(visit);
    }
  };
  (ids ?? []).forEach(visit);
  return objectIds;
};

export const unionObjects = (scene, ids) => {
  repairSceneHierarchy(scene);
  const objectIds = unionObjectIds(scene, ids ?? []);
  const skippedIds = (ids ?? []).filter((id) => {
    const node = scene.nodes[id];
    return node && (node.kind === 'reference' || node.kind === 'figure');
  });
  const [keepId, ...otherIds] = objectIds;
  const summary = {
    id: keepId ?? null,
    name: keepId ? scene.nodes[keepId].name : null,
    unionObjects: objectIds.length,
    shells: 0,
    removedIds: otherIds,
    skippedIds,
    removedGroupIds: [],
    clearedMaskIds: [],
    retargetedMaskIds: [],
    clearedIntersectionIds: [],
    retargetedIntersectionIds: [],
    madeSingleUser: [],
    volumeBefore: 0,
    volumeAfter: 0,
    changed: false,
    outcome: 'refused',
    reason: null,
  };
  const refuse = (reason, outcome = 'refused') => {
    summary.reason = reason;
    summary.outcome = outcome;
    return summary;
  };
  if (!objectIds.length) {
    return refuse(skippedIds.length
      ? 'Reference planes can\'t be unioned — select objects or a group'
      : 'Select at least one object or group first, then Union');
  }

  // Validate every source and split it into shells before
  // mutating anything, so a refusal leaves the scene untouched.
  const shells = [];
  for (const id of objectIds) {
    const node = scene.nodes[id];
    const world = meshInWorld(scene, id);
    const analysis = analyzeSolidMesh(world);
    if (!analysis.ok) {
      if (analysis.kind === 'open') {
        return refuse(`${node.name} is open — Union needs closed solids `
          + '(boundary edges found). Close it first '
          + '(Create Face / Merge & Weld)');
      }
      if (analysis.kind === 'non-manifold') {
        return refuse(`${node.name} is non-manifold (${analysis.detail}) `
          + '— Union needs closed solids');
      }
      return refuse(`${node.name} can't be unioned (${analysis.detail})`);
    }
    for (const component of analysis.components) {
      if (shellSelfIntersects(world, component.faceIndices)) {
        return refuse(objectIds.length === 1
          && analysis.components.length === 1
          ? `${node.name} self-intersects within a single shell — Union `
            + 'cleans joined separate shells; select the original '
            + 'objects, or split this shell first'
          : `${node.name} self-intersects within a single shell `
            + '— fix or split it before Union');
      }
      shells.push({
        objectId: id,
        bounds: component.bounds,
        volume: Math.abs(component.volume),
        mesh: {
          vertices: world.vertices,
          faces: component.faceIndices.map((index) => world.faces[index]),
          faceMaterials: component.faceIndices.map((index) => {
            const override = world.faceMaterials[index] ?? null;
            return id === keepId
              ? override
              : (override ?? node.materialId ?? null);
          }),
          faceTextures: component.faceIndices.map(
            (index) => cloneFaceTexture(world.faceTextures?.[index]),
          ),
        },
      });
    }
  }
  summary.shells = shells.length;
  summary.volumeBefore = shells.reduce((sum, shell) => sum + shell.volume, 0);
  summary.volumeAfter = summary.volumeBefore;

  if (objectIds.length === 1) {
    if (shells.length === 1) {
      return refuse(
        `${summary.name} is already one solid — nothing to union`, 'info',
      );
    }
    const anyTouching = shells.some((shell, i) => shells.slice(i + 1)
      .some((other) => [0, 1, 2].every(
        (axis) => shell.bounds.min[axis] <= other.bounds.max[axis]
          && other.bounds.min[axis] <= shell.bounds.max[axis],
      )));
    if (!anyTouching) {
      return refuse(`${summary.name} already holds ${shells.length} `
        + 'separate shells that don\'t intersect — nothing to union', 'info');
    }
  }

  // Sequential BSP union in world space, then weld the triangle
  // soup back into shared-vertex topology (intersection curves
  // become real edges) and validate before committing to it.
  // Nothing has mutated yet, so a CSG failure (split budget)
  // refuses cleanly instead of crashing.
  let result;
  try {
    result = unionMeshes(shells.map((shell) => shell.mesh));
  } catch (error) {
    return refuse(error.message, 'failed');
  }
  const welded = meshFromTriangles(result.triangles);
  const check = analyzeSolidMesh(welded);
  const volumeAfter = Math.abs(signedVolume(welded));
  if (!check.ok || volumeAfter <= 1e-9) {
    return refuse('Union result would be '
      + `${check.ok ? 'empty' : check.kind} `
      + '(solids touching only at an edge do this) — scene untouched',
    'failed');
  }
  summary.volumeAfter = volumeAfter;

  const keep = scene.nodes[keepId];
  const inverse = invert(worldMatrix(scene, keepId));
  const mesh = {
    vertices: welded.vertices.map((v) => transformPoint(inverse, v)),
    faces: welded.faces,
    faceMaterials: welded.faceMaterials,
    faceTextures: normalizeFaceTextures(welded),
  };
  if (signedVolume(mesh) < -1e-9) {
    mesh.faces = mesh.faces.map((face) => [...face].reverse());
  }

  // The kept object absorbs the union; if it is an instance,
  // break its link first so siblings keep the original mesh.
  // Absorbed instances simply leave their set.
  if (isInstance(scene, keepId)) {
    makeSingleUser(scene, keepId);
    summary.madeSingleUser.push(keep.name);
  }
  keep.mesh = mesh;
  delete keep.primitive;
  summary.changed = true;
  summary.outcome = 'unioned';
  return absorbObjects(scene, ids, objectIds, summary);
};

// --- Cleanup ------------------------------------------------------------------
// Shape-preserving topology cleanup of the selected objects /
// groups (groups expand, Ghost/Off included — the selection was
// explicit — reference planes skipped): collinear degree-2 and
// interior planar vertices dissolved, coplanar same-material
// seams dissolved, duplicate/unused vertices removed (see
// cleanupMesh in operations.js). Instances share one mesh, so
// each unique meshId cleans once and the result propagates to
// every sibling — counts are per unique mesh, never multiplied
// by the instance count. Parametric Plane/Circle grids are
// skipped: their segment vertices are deliberate, and cleanup
// would dissolve the grid the segment fields regenerate.

export const cleanupObjectIds = unionObjectIds;

export const cleanupObjects = (scene, ids) => {
  repairSceneHierarchy(scene);
  const objectIds = cleanupObjectIds(scene, ids ?? []);
  const skippedIds = [];
  const collectReferences = (id) => {
    const node = scene.nodes[id];
    if (!node) return;
    if (node.kind === 'reference' || node.kind === 'figure') {
      if (!skippedIds.includes(id)) skippedIds.push(id);
    } else if (node.kind === 'group') {
      (node.children ?? []).forEach(collectReferences);
    }
  };
  (ids ?? []).forEach(collectReferences);
  const summary = {
    objectIds,
    skippedIds,
    changedObjectIds: [],
    changedNames: [],
    cleanedMeshes: 0,
    removedVertices: 0,
    collinearVertices: 0,
    planarVertices: 0,
    duplicateVertices: 0,
    unusedVertices: 0,
    dissolvedSeams: 0,
    removedFaces: 0,
    skippedParametricNames: [],
    refusals: [],
    changed: false,
    outcome: 'refused',
    reason: null,
  };
  if (!objectIds.length) {
    summary.reason = skippedIds.length
      ? 'Reference planes have no mesh to clean — select objects or a group'
      : 'Select at least one object or group first, then Cleanup';
    return summary;
  }
  // One pass per unique shared mesh, in selection order.
  const byMeshId = new Map();
  for (const id of objectIds) {
    const node = scene.nodes[id];
    const key = node.meshId ?? `node:${id}`;
    if (!byMeshId.has(key)) byMeshId.set(key, []);
    byMeshId.get(key).push(id);
  }
  for (const [key, selectedIds] of byMeshId) {
    const representative = scene.nodes[selectedIds[0]];
    if (isParametricPrimitiveIntact(representative)) {
      summary.skippedParametricNames.push(representative.name);
      continue;
    }
    const result = cleanupMesh(representative.mesh, {
      defaultMaterialId: representative.materialId ?? null,
    });
    if (!result.changed) {
      if (result.reason) {
        summary.refusals.push({
          name: representative.name,
          reason: result.reason,
          detail: result.detail ?? null,
        });
      }
      continue;
    }
    // Propagate to every instance sibling, selected or not.
    for (const node of Object.values(scene.nodes)) {
      if (node.kind === 'object' && (node.meshId ?? `node:${node.id}`) === key) {
        node.mesh = result.mesh;
      }
    }
    summary.cleanedMeshes += 1;
    summary.changedObjectIds.push(...selectedIds);
    summary.changedNames.push(
      ...selectedIds.map((id) => scene.nodes[id].name),
    );
    for (const field of [
      'removedVertices', 'collinearVertices', 'planarVertices',
      'duplicateVertices', 'unusedVertices', 'dissolvedSeams',
      'removedFaces',
    ]) {
      summary[field] += result[field];
    }
  }
  summary.changed = summary.cleanedMeshes > 0;
  if (summary.changed) {
    summary.outcome = 'cleaned';
    syncSharedMeshes(scene);
  } else if (summary.refusals.length) {
    summary.outcome = 'refused';
    summary.reason = summary.refusals
      .map(({ name, reason }) => `${name}: ${reason}`).join('; ');
  } else if (summary.skippedParametricNames.length
    && summary.skippedParametricNames.length === byMeshId.size) {
    summary.outcome = 'info';
    summary.reason = 'Parametric Plane/Circle grids are skipped '
      + `(${summary.skippedParametricNames.join(', ')}) — `
      + 'their segment vertices are deliberate';
  } else {
    summary.outcome = 'info';
    summary.reason = 'Nothing to clean — no collinear, duplicate, '
      + 'unused vertices or coplanar seams found';
  }
  return summary;
};

// --- Cleaving -----------------------------------------------------------------
// Face mode is two-point: click a point on one edge of the
// selected face, click a point on another, and the face splits
// between them (ghost vertex + dotted line in the controller).
// Object mode is JED's sector cleave: a line dragged in an ortho
// pane becomes a world cutting plane (src/model/cleave.js) and
// each selected object is cut into two objects along it, keeping
// both halves.

// Two-point surface cleave of one face element. Points are
// { a, b, t } edge descriptors in mesh-local terms (vertex
// indices + parameter), so node transforms don't enter into it.
// Returns the operations result, or null (scene untouched) when
// the points don't split the face.
export const cleaveFaceBetweenPoints = (scene, element, first, second) => {
  const node = scene.nodes[element?.nodeId];
  if (!node || node.kind !== 'object') return null;
  const result = cleaveFaceBetween(node.mesh, element.index, first, second);
  if (!result) return null;
  node.mesh = result.mesh;
  syncSharedMeshes(scene, null, element.nodeId);
  return result;
};

// Surface cleave of one face element by a world plane. The plane
// is converted into the node's local space (rigid transform, so
// the normal just rotates). Returns the operations result, or
// null (scene untouched) when the plane doesn't cut the face.
// World cutting plane in a node's local space (rigid transform,
// so the normal just rotates): n·(M p) = w  =>  (Mᵀ n)·p = w − n·t.
const localPlaneForNode = (scene, id, plane) => {
  const m = worldMatrix(scene, id);
  return {
    normal: [0, 1, 2].map((col) => (
      m[col * 4] * plane.normal[0]
      + m[col * 4 + 1] * plane.normal[1]
      + m[col * 4 + 2] * plane.normal[2]
    )),
    w: plane.w - (plane.normal[0] * m[12]
      + plane.normal[1] * m[13] + plane.normal[2] * m[14]),
  };
};

export const cleaveFaceElement = (scene, element, plane) => {
  const node = scene.nodes[element?.nodeId];
  if (!node || node.kind !== 'object' || !plane?.normal) return null;
  const result = cleaveFace(
    node.mesh, element.index, localPlaneForNode(scene, element.nodeId, plane),
  );
  if (!result) return null;
  node.mesh = result.mesh;
  syncSharedMeshes(scene, null, element.nodeId);
  return result;
};

// Object ids a cleave selection expands to: objects themselves,
// groups to their descendant objects, reference planes skipped
// (not cleavable), duplicates removed.
export const cleavableObjectIds = (scene, ids) => {
  const out = [];
  const visit = (id) => {
    const node = scene.nodes[id];
    if (!node) return;
    if (node.kind === 'object') {
      if (!out.includes(id)) out.push(id);
    } else if (node.kind === 'group') {
      node.children.forEach(visit);
    }
  };
  (ids ?? []).forEach(visit);
  return out;
};

// Does the world plane pass through any cleavable object in
// `ids` (strict vertices on both sides, beyond the clipper's
// on-plane tolerance)? Lets callers tell a genuine miss/tangent
// from a plane that crosses the selection but produced no valid
// halves — the latter must not be reported as "missed".
export const planeCrossesObjects = (scene, ids, plane) => {
  if (!plane?.normal) return false;
  const length = Math.hypot(...plane.normal);
  if (!length) return false;
  return cleavableObjectIds(scene, ids).some((id) => {
    const distances = meshInWorld(scene, id).vertices.map((v) => (
      plane.normal[0] * v[0] + plane.normal[1] * v[1]
      + plane.normal[2] * v[2] - plane.w
    ) / length);
    return distances.some((d) => d > 2e-5)
      && distances.some((d) => d < -2e-5);
  });
};

// Sector cleave: cut each object in `ids` (groups expanded) into
// two objects along the world plane, keeping both halves. Each
// half is polygon-clipped against the plane in local space
// (cleave.js clipMeshByPlane): untouched faces keep their exact
// vertices/indices, quads stay quads, only crossing faces gain
// vertices and the cut gains a cap face. The old half-space CSG
// route remains only as a fallback when clipping can't produce
// a clean result (it triangulates everything, like a bake).
// The original node keeps the
// negative-side half (id/name/color/transform/parent); the
// positive-side half is a new node "<name> cleave" beside it in
// the same parent, same color/transform. Objects the plane misses
// (or only touches) are untouched. Mask rules: both halves of a
// mask keep masking its target (their union is the original mask
// volume), unless the target is itself being cleaved; masks
// pointing AT a cleaved object are cleared (one maskFor cannot
// name both halves) and counted in `clearedMaskIds`. Intersection
// volumes are cleared when either they or their target is cleaved
// (both halves applying would keep only the cleave plane), counted
// in `clearedIntersectionIds`.
// Returns { cleaved: [{ id, newId, name }], untouchedIds,
// clearedMaskIds, resultIds } or null when nothing was cut
// (scene untouched).
export const cleaveObjects = (scene, ids, plane) => {
  if (!plane?.normal) return null;
  repairSceneHierarchy(scene);
  const objectIds = cleavableObjectIds(scene, ids);
  if (!objectIds.length) return null;

  // Plan every cut before mutating: both half volumes must be
  // real for the plane to count as cutting the object.
  const plans = [];
  const untouchedIds = [];
  for (const id of objectIds) {
    const node = scene.nodes[id];
    const originalVolume = Math.abs(signedVolume(node.mesh));
    const tolerance = Math.max(1e-9, originalVolume * 1e-7);
    // Polygon clip in local space first: untouched faces and
    // vertices survive verbatim. Both half volumes must be real
    // for the plane to count as cutting the object.
    const clipped = clipMeshByPlane(
      node.mesh, localPlaneForNode(scene, id, plane),
    );
    if (clipped
      && Math.abs(signedVolume(clipped.negative)) > tolerance
      && Math.abs(signedVolume(clipped.positive)) > tolerance) {
      plans.push({
        id, negative: clipped.negative, positive: clipped.positive,
      });
      continue;
    }
    // Plane miss/tangent (no strict vertices on both sides) is a
    // no-op; only a genuine clip failure falls back to CSG.
    const world = meshInWorld(scene, id);
    const distances = world.vertices.map((v) => (
      plane.normal[0] * v[0] + plane.normal[1] * v[1]
      + plane.normal[2] * v[2] - plane.w
    ));
    if (!distances.some((d) => d > 1e-9)
      || !distances.some((d) => d < -1e-9)) {
      untouchedIds.push(id);
      continue;
    }
    const onPlane = plane.normal.map((c) => c * plane.w);
    const radius = Math.max(...world.vertices.map((v) => Math.hypot(
      v[0] - onPlane[0], v[1] - onPlane[1], v[2] - onPlane[2],
    )));
    const extent = radius * 2 + 2;
    const halves = [1, -1].map((sign) => subtractMeshes(
      world, [halfSpaceBoxMesh(plane, sign, extent)],
    ));
    // halves[0] kept the negative side (positive box subtracted),
    // halves[1] kept the positive side.
    if (halves.some((half) => !half.triangles.length
      || half.volume <= tolerance)) {
      untouchedIds.push(id);
    } else {
      const inverse = invert(worldMatrix(scene, id));
      const toLocalMesh = (half) => {
        const welded = meshFromTriangles(half.triangles);
        const mesh = {
          vertices: welded.vertices.map((v) => transformPoint(inverse, v)),
          faces: welded.faces,
          faceMaterials: welded.faceMaterials,
          faceTextures: normalizeFaceTextures(welded),
        };
        if (signedVolume(mesh) < -1e-9) {
          mesh.faces = mesh.faces.map((face) => [...face].reverse());
        }
        return mesh;
      };
      plans.push({
        id,
        negative: toLocalMesh(halves[0]),
        positive: toLocalMesh(halves[1]),
      });
    }
  }
  if (!plans.length) return null;

  const cleavedIds = new Set(plans.map((plan) => plan.id));
  const clearedMaskIds = [];
  const clearedIntersectionIds = [];
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'reference' || node.kind === 'figure') continue;
    // A mask whose target is being cleaved can't follow both
    // halves; a cleaved mask keeps its target unless that target
    // is also being cleaved (same problem from the other side).
    // Group modifiers follow the same rules; cleaving a volume
    // object inside a modifier group needs no clearing — the
    // halves stay in the group and its union volume is unchanged.
    if (node.maskFor && cleavedIds.has(node.maskFor)) {
      node.maskFor = null;
      clearedMaskIds.push(node.id);
    }
    if (node.intersectFor
      && (cleavedIds.has(node.intersectFor) || cleavedIds.has(node.id))) {
      node.intersectFor = null;
      clearedIntersectionIds.push(node.id);
    }
  }

  const cleaved = [];
  const madeSingleUser = [];
  for (const plan of plans) {
    const node = scene.nodes[plan.id];
    // Object cleave halves diverge from the shared mesh: break
    // the link first so sibling instances keep the whole object.
    if (isInstance(scene, plan.id)) {
      makeSingleUser(scene, plan.id);
      madeSingleUser.push(node.name);
    }
    const newId = allocId(scene);
    const sibling = {
      ...node,
      id: newId,
      name: `${node.name} cleave`,
      mesh: plan.positive,
      meshId: allocMeshId(scene),
      position: [...node.position],
      rotationDeg: [...node.rotationDeg],
      // Both halves of a mask keep masking the target (cleared
      // above when the target itself was cleaved). Intersection
      // assignment was cleared above for cleaved volumes.
      maskFor: node.maskFor,
      intersectFor: null,
    };
    delete sibling.primitive;
    delete node.primitive;
    node.mesh = plan.negative;
    scene.nodes[newId] = sibling;
    const parentId = parentOf(scene, plan.id);
    const siblings = parentId ? scene.nodes[parentId].children : scene.roots;
    const at = siblings.indexOf(plan.id);
    if (at >= 0) siblings.splice(at + 1, 0, newId);
    else siblings.push(newId); // orphan original: half joins it at root
    cleaved.push({ id: plan.id, newId, name: node.name });
  }

  syncSharedMeshes(scene);
  return {
    cleaved,
    untouchedIds,
    clearedMaskIds,
    clearedIntersectionIds,
    madeSingleUser,
    // The cleaved-off (positive-side) halves, for selection.
    resultIds: cleaved.map((entry) => entry.newId),
  };
};

// --- Serialization ------------------------------------------------------------

// Serialized coordinates are rounded to 6 decimal places (a micron
// at scene scale) so float dust from cleave/CSG arithmetic —
// 0.6561000000000001 and friends — doesn't bloat exports. Rounding
// applies to a copy only; the live scene is never mutated. A mesh
// whose vertices would collapse onto each other, or whose faces
// would degenerate, at that precision (sub-micron slivers) is
// serialized unrounded instead: topology is index-based and shared
// vertices are single points, so rounding can move a point but can
// never detach a face — the guard covers the only real hazard,
// distinct points becoming one.
const SERIALIZE_DECIMALS = 6;

const roundSerialized = (value) => {
  if (!Number.isFinite(value)) return value;
  const rounded = Number(value.toFixed(SERIALIZE_DECIMALS));
  return rounded === 0 ? 0 : rounded; // normalize -0
};

const roundVec3 = (vec) => (Array.isArray(vec)
  ? vec.map(roundSerialized)
  : vec);

// Newell area magnitude (twice the polygon area); ~0 = degenerate.
const faceArea2 = (vertices, face) => {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  face.forEach((index, i) => {
    const a = vertices[index];
    const b = vertices[face[(i + 1) % face.length]];
    if (!a || !b) return;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  });
  return Math.hypot(nx, ny, nz);
};

const roundedMeshFull = (mesh) => {
  if (!mesh || !Array.isArray(mesh.vertices) || !Array.isArray(mesh.faces)
    || !mesh.vertices.every((v) => Array.isArray(v))
    || !mesh.faces.every((f) => Array.isArray(f))) {
    return mesh;
  }
  const vertices = mesh.vertices.map(roundVec3);
  // Distinct vertices must stay distinct.
  const seen = new Map();
  for (let i = 0; i < vertices.length; i += 1) {
    const key = vertices[i].join(',');
    const prior = seen.get(key);
    if (prior !== undefined
      && mesh.vertices[prior].some((c, axis) => c !== mesh.vertices[i][axis])) {
      return {
        vertices: mesh.vertices.map((v) => [...v]),
        faces: mesh.faces,
        faceMaterials: mesh.faces.map(
          (_, index) => mesh.faceMaterials?.[index] ?? null,
        ),
        faceTextures: normalizeFaceTextures(mesh),
      };
    }
    seen.set(key, i);
  }
  // No face may become degenerate.
  for (const face of mesh.faces) {
    if (faceArea2(mesh.vertices, face) > 1e-12
      && faceArea2(vertices, face) <= 1e-12) {
      return {
        vertices: mesh.vertices.map((v) => [...v]),
        faces: mesh.faces,
        faceMaterials: mesh.faces.map(
          (_, index) => mesh.faceMaterials?.[index] ?? null,
        ),
        faceTextures: normalizeFaceTextures(mesh),
      };
    }
  }
  return {
    vertices,
    faces: mesh.faces,
    faceMaterials: mesh.faces.map(
      (_, index) => mesh.faceMaterials?.[index] ?? null,
    ),
    faceTextures: normalizeFaceTextures(mesh).map((transform) => (
      transform
        ? {
          offset: transform.offset.map(roundSerialized),
          scale: transform.scale.map(roundSerialized),
          rotation: roundSerialized(transform.rotation),
        }
        : null
    )),
  };
};

// All-null per-face arrays carry no information (import defaults
// them back), so they are omitted from the file entirely.
const roundedMesh = (mesh) => {
  const rounded = roundedMeshFull(mesh);
  if (!rounded || typeof rounded !== 'object') return rounded;
  const copy = { ...rounded };
  if (Array.isArray(copy.faceMaterials)
    && copy.faceMaterials.every((value) => value == null)) {
    delete copy.faceMaterials;
  }
  if (Array.isArray(copy.faceTextures)
    && copy.faceTextures.every((value) => value == null)) {
    delete copy.faceTextures;
  }
  return copy;
};

const roundedNode = (node) => {
  const copy = {
    ...node,
    position: roundVec3(node.position),
    rotationDeg: roundVec3(node.rotationDeg),
  };
  // Canonical tri-state + synced boolean mirror in every export /
  // autosave / undo snapshot, even for legacy in-memory nodes.
  normalizeNodeVisibility(copy);
  if (!(copy.library && typeof copy.showLibrarySubtree === 'boolean')) {
    delete copy.showLibrarySubtree;
  }
  // Mesh geometry lives once in the top-level meshes table
  // (keyed by meshId); the node keeps only the reference plus
  // its small shared-data mirrors (materialId/color/primitive).
  if (node.kind === 'object') delete copy.mesh;
  // Parametric segment counts persist only while the mesh still
  // matches the generator; a stale param set exports as the
  // plain mesh it now is.
  if (copy.primitive) {
    if (isParametricPrimitiveIntact(node)) {
      copy.primitive = normalizePrimitiveParams(node.primitive);
    } else {
      delete copy.primitive;
    }
  }
  if (node.kind === 'group' && Array.isArray(node.children)) {
    copy.children = [...node.children];
  }
  if (node.kind === 'figure') {
    copy.height = roundSerialized(node.height);
  }
  if (node.scale) copy.scale = roundVec3(node.scale);
  if (node.kind === 'reference') {
    copy.width = roundSerialized(node.width);
    // aspect stays exact: it is the image's width/height ratio, and
    // rounding it would rescale the derived height on every cycle.
    copy.opacity = roundSerialized(node.opacity);
    copy.bakedPosition = roundVec3(node.bakedPosition ?? [0, 0, 0]);
    copy.bakedRotationDeg = roundVec3(node.bakedRotationDeg ?? [0, 0, 0]);
    copy.crop = node.crop
      ? Object.fromEntries(Object.entries(node.crop)
        .map(([key, value]) => [key, roundSerialized(value)]))
      : null;
  }
  return copy;
};

export const serializeScene = (scene) => {
  // Never persist a corrupt hierarchy: autosave/export/undo
  // snapshots all pass through here, so repair in place first.
  repairSceneHierarchy(scene);
  ensureSceneMaterials(scene);
  syncSharedMeshes(scene);
  // Mesh dedupe (v1.82.0): each shared mesh is written ONCE in a
  // top-level meshes table keyed by meshId; object nodes carry
  // only the meshId reference. Import re-shares the table entry
  // onto every node naming it, preserving instance identity.
  // Pre-1.82 files (mesh inline on every node, no table) still
  // import — see deserializeSceneWithReport.
  const { meshes: _liveMeshes, ...serializable } = scene;
  const representative = new Map(); // meshId -> first node using it
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'object' && node.meshId
      && !representative.has(node.meshId)) {
      representative.set(node.meshId, node);
    }
  }
  const meshes = Object.fromEntries(
    [...representative.entries()].map(([meshId, node]) => [meshId, {
      mesh: roundedMesh(node.mesh),
    }]),
  );
  return JSON.stringify({
    version: 1,
    ...serializable,
    meshes,
    nodes: Object.fromEntries(
      Object.entries(scene.nodes).map(([id, node]) => [id, roundedNode(node)]),
    ),
    roots: [...scene.roots],
    materials: Object.fromEntries(
      Object.entries(scene.materials).map(([id, material]) => {
        const normalized = normalizeMaterial(material, id);
        return [id, {
          ...normalized,
          roughness: roundSerialized(normalized.roughness),
          metalness: roundSerialized(normalized.metalness),
          opacity: roundSerialized(normalized.opacity),
          texture: normalized.texture
            ? {
              ...normalized.texture,
              size: roundSerialized(normalized.texture.size),
              // aspect stays exact, like reference planes.
            }
            : null,
          bump: normalized.bump
            ? {
              ...normalized.bump,
              strength: roundSerialized(normalized.bump.strength),
              scale: roundSerialized(normalized.bump.scale),
            }
            : null,
        }];
      }),
    ),
    nextMaterialId: scene.nextMaterialId,
  });
};

// --- Space-export import -------------------------------------------------------
// The try-it Space exports a flatter shape than this source:
//   { app:'SED', objects:[{ id, kind:'box'|'wedge'|..., name,
//       vertices:[{x,y,z}], faces:[[i,...]], position:{x,y,z},
//       rotation:{x,y,z} (degrees, as in the inspector), scale,
//       color, groupId, maskTarget:null|{type:'object'|'group',id} }],
//     groups:[...] }
// Convert it to the node graph above so a Space scene imports into
// the Pages build. Ids/names/colors are preserved where possible;
// uniform (or per-axis) scale is baked into the vertices because
// source nodes have no scale of their own. Group entries are handled
// defensively (memberIds / children / objectIds / members lists,
// and/or each object's groupId), as are reference planes; unknown
// object kinds without mesh data are skipped rather than crashing
// the whole import. The converted scene then goes through the same
// normalization as a native import (winding repair, mask targets).

const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

// [x,y,z] from an array or an {x,y,z} object; junk axes become 0.
const vec3From = (value) => (Array.isArray(value)
  ? [0, 1, 2].map((axis) => finiteOr(value[axis], 0))
  : [finiteOr(value?.x, 0), finiteOr(value?.y, 0), finiteOr(value?.z, 0)]);

// Per-axis scale factors from a number, [x,y,z], or {x,y,z}.
const scaleFactorsFrom = (value) => {
  if (Number.isFinite(value)) return [value, value, value];
  if (Array.isArray(value) || (value && typeof value === 'object')) {
    return vec3From(value).map((factor) => (factor === 0 ? 1 : factor));
  }
  return [1, 1, 1];
};

const convertSpaceScene = (data) => {
  const scene = createScene();
  const usedIds = new Set();
  // Keep the Space id when it's a usable unique string; otherwise
  // allocate a fresh one. Returns the id actually used.
  const claimId = (wanted) => {
    if (typeof wanted === 'string' && wanted && !usedIds.has(wanted)) {
      usedIds.add(wanted);
      return wanted;
    }
    let id = allocId(scene);
    while (usedIds.has(id)) id = allocId(scene);
    usedIds.add(id);
    return id;
  };
  const nameOr = (value, fallback) => (
    typeof value === 'string' && value ? value : fallback
  );

  // Groups first so objects can parent into them. Membership is
  // resolved after every node exists (below).
  const groupEntries = Array.isArray(data.groups) ? data.groups : [];
  const groupIdBySpaceId = new Map();
  for (const entry of groupEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const id = claimId(entry.id);
    if (typeof entry.id === 'string') groupIdBySpaceId.set(entry.id, id);
    const groupMaskTarget = entry.maskTarget ?? entry.maskFor;
    const groupIntersectTarget = entry.intersectTarget ?? entry.intersectFor;
    scene.nodes[id] = {
      id,
      kind: 'group',
      name: nameOr(entry.name, 'Group'),
      children: [],
      position: vec3From(entry.position),
      rotationDeg: vec3From(entry.rotationDeg ?? entry.rotation),
      maskFor: typeof groupMaskTarget === 'string'
        ? groupMaskTarget : (groupMaskTarget?.id ?? null),
      intersectFor: typeof groupIntersectTarget === 'string'
        ? groupIntersectTarget : (groupIntersectTarget?.id ?? null),
      locked: entry.locked === true,
      visibility: normalizeVisibility(entry.visibility, entry.visible),
      visible: normalizeVisibility(entry.visibility, entry.visible) !== 'off',
    };
  }

  const objectIdBySpaceId = new Map();
  const parentWanted = new Map(); // node id -> Space group id
  let objectCount = 0;
  for (const entry of data.objects) {
    if (!entry || typeof entry !== 'object') continue;
    const position = vec3From(entry.position);
    const rotationDeg = vec3From(entry.rotationDeg ?? entry.rotation);
    let node = null;
    if (entry.kind === 'reference') {
      // Best effort: field names mirror the source reference node,
      // with a few plausible aliases for the image.
      const image = [entry.image, entry.dataUrl, entry.imageData, entry.src]
        .find((value) => typeof value === 'string') ?? '';
      const scale = scaleFactorsFrom(entry.scale)[0];
      const width = finiteOr(entry.width, REFERENCE_DEFAULTS.width) * Math.abs(scale);
      const aspect = Number.isFinite(entry.aspect) && entry.aspect > 0
        ? entry.aspect
        : (Number.isFinite(entry.height) && entry.height > 0
          ? width / entry.height : aspectFromDataUrl(image));
      node = normalizeReference({
        ...REFERENCE_DEFAULTS,
        kind: 'reference',
        name: nameOr(entry.name, 'Reference'),
        image,
        width,
        aspect,
        opacity: entry.opacity,
        depth: entry.depth,
        side: entry.side,
        showInPerspective: entry.showInPerspective,
        locked: entry.locked,
        visibility: entry.visibility,
        visible: entry.visible,
        flipH: entry.flipH,
        flipV: entry.flipV,
        position,
        rotationDeg,
      });
    } else if (Array.isArray(entry.vertices) && Array.isArray(entry.faces)) {
      // Any mesh-bearing kind (box/wedge/sphere/cylinder/custom)
      // becomes a plain editable object; scale bakes into vertices.
      const factors = scaleFactorsFrom(entry.scale);
      const vertices = entry.vertices.map((vertex) => vec3From(vertex)
        .map((component, axis) => component * factors[axis]));
      const faces = entry.faces
        .filter((face) => Array.isArray(face) && face.length >= 3
          && face.every((index) => Number.isInteger(index)
            && index >= 0 && index < vertices.length))
        .map((face) => [...face]);
      if (!vertices.length || !faces.length) continue;
      const maskTarget = entry.maskTarget ?? entry.maskFor;
      const intersectTarget = entry.intersectTarget ?? entry.intersectFor;
      node = {
        kind: 'object',
        name: nameOr(entry.name, `Object ${objectCount + 1}`),
        color: typeof entry.color === 'string' && entry.color
          ? entry.color : PALETTE[objectCount % PALETTE.length],
        mesh: { vertices, faces },
        position,
        rotationDeg,
        // Resolved to a converted id below, once all nodes exist.
        maskFor: typeof maskTarget === 'string'
          ? maskTarget : (maskTarget?.id ?? null),
        intersectFor: typeof intersectTarget === 'string'
          ? intersectTarget : (intersectTarget?.id ?? null),
        locked: entry.locked === true,
        visibility: normalizeVisibility(entry.visibility, entry.visible),
        visible: normalizeVisibility(entry.visibility, entry.visible) !== 'off',
      };
      objectCount += 1;
    } else {
      continue; // unknown kind without mesh data: skip, don't crash
    }
    node.id = claimId(entry.id);
    scene.nodes[node.id] = node;
    if (typeof entry.id === 'string') objectIdBySpaceId.set(entry.id, node.id);
    if (typeof entry.groupId === 'string') parentWanted.set(node.id, entry.groupId);
  }

  // Resolve modifier targets through the id maps (object or group).
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'reference' || node.kind === 'figure') continue;
    if (node.maskFor) {
      node.maskFor = objectIdBySpaceId.get(node.maskFor)
        ?? groupIdBySpaceId.get(node.maskFor)
        ?? (scene.nodes[node.maskFor] ? node.maskFor : null);
    }
    if (node.intersectFor) {
      node.intersectFor = objectIdBySpaceId.get(node.intersectFor)
        ?? groupIdBySpaceId.get(node.intersectFor)
        ?? (scene.nodes[node.intersectFor] ? node.intersectFor : null);
    }
  }

  // Membership: group member lists and objects' groupId, first
  // claim wins so a node never ends up with two parents. Nested
  // groups work via a group's own groupId/parentId or membership.
  const parented = new Set();
  const adopt = (groupId, spaceChildId) => {
    const childId = objectIdBySpaceId.get(spaceChildId)
      ?? groupIdBySpaceId.get(spaceChildId)
      ?? (scene.nodes[spaceChildId] ? spaceChildId : null);
    if (!childId || childId === groupId || parented.has(childId)) return;
    // Refuse cycles (a group adopting its own ancestor).
    if (descendantsOf(scene, childId).includes(groupId)) return;
    scene.nodes[groupId].children.push(childId);
    parented.add(childId);
  };
  for (const entry of groupEntries) {
    if (!entry || typeof entry !== 'object') continue;
    const groupId = groupIdBySpaceId.get(entry.id);
    if (!groupId) continue;
    const members = entry.memberIds ?? entry.children
      ?? entry.objectIds ?? entry.members ?? [];
    if (Array.isArray(members)) members.forEach((member) => adopt(groupId, member));
    const parentSpaceId = entry.groupId ?? entry.parentId;
    if (typeof parentSpaceId === 'string') parentWanted.set(groupId, parentSpaceId);
  }
  for (const [nodeId, spaceGroupId] of parentWanted) {
    const groupId = groupIdBySpaceId.get(spaceGroupId);
    if (groupId) adopt(groupId, nodeId);
  }

  scene.roots = Object.keys(scene.nodes).filter((id) => !parented.has(id));
  // Future allocId calls must not collide with preserved n<number> ids.
  for (const id of usedIds) {
    const match = /^n(\d+)$/.exec(id);
    if (match) scene.nextId = Math.max(scene.nextId, Number(match[1]) + 1);
  }
  return scene;
};

// Repair the node hierarchy of a native import: ids match their
// keys, transforms are finite vec3s, every node has exactly one
// parent (first claim wins, in root order then node order), cycles
// and duplicate/missing child references are dropped, orphans are
// appended to the roots instead of vanishing, and nextId advances
// past preserved n<number> ids so a later add cannot overwrite a
// node. Valid scenes pass through unchanged.
const normalizeHierarchy = (scene) => {
  const nodes = {};
  for (const [id, node] of Object.entries(scene.nodes ?? {})) {
    if (!node || typeof node !== 'object') continue;
    if (!['object', 'group', 'reference', 'figure'].includes(node.kind)) continue;
    node.id = id;
    // Tri-state visibility; legacy visible:false -> 'off'.
    normalizeNodeVisibility(node);
    // Selection lock (all kinds; legacy scenes: only reference
    // planes carried it, objects/groups default unlocked).
    node.locked = node.locked === true;
    node.name = typeof node.name === 'string' && node.name ? node.name : id;
    node.position = vec3From(node.position);
    node.rotationDeg = vec3From(node.rotationDeg);
    // Library instance scale: positive finite vec3 or dropped.
    if (node.scale !== undefined) {
      const scale = vec3From(node.scale);
      if (scale.every((value) => value > 0)) node.scale = scale;
      else delete node.scale;
    }
    // Library stamp: only a group carrying embedded variants is
    // an instance; junk stamps drop (plain group again).
    if (node.library !== undefined
      && !(node.kind === 'group' && node.library
        && Array.isArray(node.library.variants)
        && node.library.variants.length)) {
      delete node.library;
    }
    // Explicit Show/Hide Subtree: boolean on a library instance
    // only; absent follows the auto-expand preference.
    if (!(node.library && typeof node.showLibrarySubtree === 'boolean')) {
      delete node.showLibrarySubtree;
    }
    // Linked-group fields: well-formed ids only, both or neither.
    if (!(typeof node.linkedGroupId === 'string'
      && /^lg-[A-Za-z0-9_-]+$/.test(node.linkedGroupId)
      && typeof node.linkKey === 'string'
      && /^lk-[A-Za-z0-9_-]+$/.test(node.linkKey))) {
      delete node.linkedGroupId;
      delete node.linkKey;
    }
    if (node.kind === 'group' && !Array.isArray(node.children)) {
      node.children = [];
    }
    if (node.kind !== 'reference' && node.kind !== 'figure') {
      node.maskFor = typeof node.maskFor === 'string' ? node.maskFor : null;
      node.intersectFor = typeof node.intersectFor === 'string'
        ? node.intersectFor : null;
    }
    if (node.kind === 'object') {
      // A mesh-less object is a valid empty object (delete-all-faces
      // leaves one); junk mesh data normalizes to that, not a crash
      // in bounds/vertex-target code.
      const vertices = Array.isArray(node.mesh?.vertices)
        ? node.mesh.vertices.map((v) => vec3From(v))
        : [];
      const rawFaces = Array.isArray(node.mesh?.faces)
        ? node.mesh.faces : [];
      const keptIndices = rawFaces
        .map((face, index) => ({ face, index }))
        .filter(({ face }) => Array.isArray(face)
          && face.length >= 3
          && face.every((index) => Number.isInteger(index)
            && index >= 0 && index < vertices.length))
        .map(({ index }) => index);
      const faces = keptIndices.map((index) => [...rawFaces[index]]);
      node.mesh = {
        vertices,
        faces,
        faceMaterials: keptIndices.map(
          (index) => node.mesh?.faceMaterials?.[index] ?? null,
        ),
        faceTextures: keptIndices.map(
          (index) => cloneFaceTexture(node.mesh?.faceTextures?.[index]),
        ),
      };
    }
    nodes[id] = node;
  }
  // A scene whose every node is junk is corrupt, not repairable:
  // throw so autosave falls back to the starter scene instead of
  // silently opening empty.
  if (Object.keys(scene.nodes ?? {}).length && !Object.keys(nodes).length) {
    throw new Error('Not a SED scene (no valid nodes)');
  }
  scene.nodes = nodes;
  return repairSceneHierarchy(scene);
};

export const deserializeSceneWithReport = (json) => {
  // Clone object input: normalization mutates nodes in place, and
  // callers (scene-library migration) keep the original verbatim.
  const data = typeof json === 'string'
    ? JSON.parse(json)
    : JSON.parse(JSON.stringify(json ?? null));
  const isSpaceExport = Array.isArray(data?.objects);
  if (!isSpaceExport
    && (data?.version !== 1 || typeof data.nodes !== 'object' || !Array.isArray(data.roots))) {
    throw new Error('Not a SED scene (version 1 expected)');
  }
  const scene = isSpaceExport
    ? convertSpaceScene(data)
    : {
      nodes: data.nodes,
      roots: data.roots,
      nextId: data.nextId ?? 1,
      materials: data.materials ?? {},
      nextMaterialId: data.nextMaterialId ?? 1,
      meshes: {},
      nextMeshId: data.nextMeshId ?? 1,
      nextLinkedGroupId: data.nextLinkedGroupId ?? 1,
      nextLinkKey: data.nextLinkKey ?? 1,
      // Editing scene opened from a library item: keep the source
      // stamp so re-export preserves id/createdAt/variants.
      ...(data.librarySource?.item
        ? { librarySource: data.librarySource } : {}),
    };
  // Mesh dedupe table (v1.82.0): object nodes reference geometry
  // by meshId; hand each node its table mesh before normalization
  // (syncSharedMeshes below re-shares one object per meshId).
  // Pre-1.82 files carry the mesh inline on the node and have no
  // table — those nodes already have their mesh and pass through.
  // A node naming a missing table entry normalizes to an empty
  // mesh, same as junk inline mesh data.
  if (!isSpaceExport && data.meshes && typeof data.meshes === 'object') {
    for (const node of Object.values(scene.nodes ?? {})) {
      if (node?.kind !== 'object' || node.mesh) continue;
      const entry = data.meshes[node.meshId];
      const mesh = entry?.mesh ?? entry;
      if (mesh && Array.isArray(mesh.vertices)) node.mesh = mesh;
    }
  }
  const repairReport = normalizeHierarchy(scene);
  for (const node of Object.values(scene.nodes)) {
    if (node.kind === 'reference') normalizeReference(node);
    if (node.kind === 'figure') normalizeFigure(node);
    if (node.kind === 'reference' || node.kind === 'figure') continue;
    // Space-export meshes can wind inward (its old wedge/pyramid/
    // cylinder primitives were inside-out), which flips lighting
    // normals and mask CSG inside/outside — reverse those to wind
    // outward. Native scenes preserve winding exactly: since Flip
    // Faces exists, inward winding is user data, and undo/autosave/
    // export must not silently flip it back (Recalculate Outside
    // is the explicit repair; CSG orientation-normalizes masks
    // internally either way).
    if (isSpaceExport && node.mesh && signedVolume(node.mesh) < -1e-9) {
      node.mesh.faces = node.mesh.faces.map((face) => [...face].reverse());
    }
    // Parametric Plane/Circle params survive import only while
    // the mesh still matches the generator (junk/stale params
    // drop to a plain mesh, counts clamp to range).
    if (node.primitive) {
      if (isParametricPrimitiveIntact(node)) {
        node.primitive = normalizePrimitiveParams(node.primitive);
      } else {
        delete node.primitive;
      }
    }
    // Modifiers target objects/groups only — never reference
    // planes or their own descendants, and a node is never both
    // a mask and an Intersection volume.
    if (!node.maskFor || node.maskFor === node.id || !scene.nodes[node.maskFor]
      || ['reference', 'figure'].includes(scene.nodes[node.maskFor].kind)
      || descendantsOf(scene, node.id).includes(node.maskFor)) {
      node.maskFor = null;
    }
    if (!node.intersectFor || node.intersectFor === node.id
      || !scene.nodes[node.intersectFor]
      || ['reference', 'figure'].includes(scene.nodes[node.intersectFor].kind)
      || descendantsOf(scene, node.id).includes(node.intersectFor)
      || node.maskFor) {
      node.intersectFor = null;
    }
  }
  // Legacy scenes (pre-1.1) stored screen-space reference images per
  // view type at top level: { references: { front: {dataUrl, opacity,
  // scale, offsetX, offsetY}, ... } }. Convert each to a reference
  // plane facing that view at the origin; width approximates the old
  // screen scale (4m at scale 1), opacity carries over, pixel offsets
  // have no world meaning and are dropped. The key is not re-exported.
  // Instances: nodes sharing a meshId re-share one mesh object
  // (legacy scenes without meshId each get their own). Runs after
  // winding/primitive normalization so the canonical copy is clean.
  // Materials: normalize the library, migrate legacy flat colours
  // to shared default materials, clear dangling assignments.
  ensureSceneMaterials(scene);
  syncSharedMeshes(scene);
  // Linked groups: advance allocators, strip orphan fields
  // (copies themselves are left exactly as stored).
  syncLinkedGroups(scene);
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
  return { scene, repairReport };
};

export const deserializeScene = (json) => deserializeSceneWithReport(json).scene;

// The starter scene: two boxes, so grouping/moving is demonstrable at once.
export const createStarterScene = () => {
  const scene = createScene();
  addBox(scene, { name: 'Box A', position: [-1.75, 1, 0] });
  addBox(scene, { name: 'Box B', position: [1.75, 1, 0] });
  return scene;
};
