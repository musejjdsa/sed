// Built-in library items: shipped with SED, always present in
// Insert from Library, marked Built-in, never stored in the
// browser-local library and never deleted. Items are generated
// programmatically (a few KB of code) instead of embedding their
// JSON (the door alone is ~780 KB pretty-printed), then handed
// out as fresh normalized copies so callers can never mutate
// the cached originals.
//
// A local item with a built-in's id (e.g. the door JSON imported
// before it shipped built-in) is shadowed by the built-in in
// the picker — one row, not two identical doors. Export Pack
// covers the user's own items only: built-ins are already in
// every copy of SED.

import {
  addBox, addCylinder, createScene, groupNodes,
} from './scene-model.js';
import {
  addVariantToLibraryItem, createLibraryItem,
  normalizeLibraryItem,
} from './library-item.js';

// --- Standard Door (ADA) -------------------------------------
// 36in x 80in x 1.75in slab, off-white, two-panel moulding both
// faces, lever handle both sides at 36in, three hinge barrels.
// Origin at centre-bottom of the closed footprint; slab width
// along X, thickness along Z. Hinge-left = hinge at -X viewed
// from +Z (front); opening inward swings toward -Z.
const IN = 0.0254;
const DOOR_W = 36 * IN;
const DOOR_H = 80 * IN;
const DOOR_T = 1.75 * IN;
const KNOB_H = 36 * IN;
const DOOR_STAMP = '2027-01-02T00:00:00.000Z';

const buildDoorScene = ({ hingeRight = false, angleDeg = 0 } = {}) => {
  const scene = createScene();
  scene.materials.m1 = {
    id: 'm1', name: 'Door Off-White', color: '#f2efe9',
    roughness: 0.55, metalness: 0, opacity: 1, emissive: '#000000',
  };
  scene.materials.m2 = {
    id: 'm2', name: 'Satin Nickel', color: '#b8bcc0',
    roughness: 0.35, metalness: 0.85, opacity: 1, emissive: '#000000',
  };
  scene.nextMaterialId = 3;
  const s = hingeRight ? -1 : 1; // leaf extends +X from hinge (left)
  const hingeX = -s * DOOR_W / 2;
  const parts = [];
  const box = (name, position, size, materialId = 'm1') => {
    const id = addBox(scene, { name, position, size });
    scene.nodes[id].materialId = materialId;
    scene.nodes[id].color = scene.materials[materialId].color;
    parts.push(id);
    return id;
  };
  box('Door Slab', [0, DOOR_H / 2, 0], [DOOR_W, DOOR_H, DOOR_T]);
  // Panel moulding: two raised panels per face, 4 strips each.
  const panels = [
    { cy: DOOR_H * 0.72, h: DOOR_H * 0.38 },
    { cy: DOOR_H * 0.27, h: DOOR_H * 0.34 },
  ];
  for (const face of [1, -1]) {
    for (const [pi, p] of panels.entries()) {
      const pw = DOOR_W * 0.62;
      const z = face * (DOOR_T / 2 + 0.006);
      const strip = 0.035;
      const depth = 0.012;
      box(`Panel ${pi + 1} Top`, [0, p.cy + p.h / 2, z], [pw, strip, depth]);
      box(`Panel ${pi + 1} Bottom`, [0, p.cy - p.h / 2, z], [pw, strip, depth]);
      box(`Panel ${pi + 1} Left`, [-pw / 2, p.cy, z], [strip, p.h, depth]);
      box(`Panel ${pi + 1} Right`, [pw / 2, p.cy, z], [strip, p.h, depth]);
    }
  }
  // Lever handle both sides near the latch edge, 36in high.
  const knobX = s * (DOOR_W / 2 - 2.75 * IN);
  for (const face of [1, -1]) {
    const side = face > 0 ? 'Front' : 'Back';
    const rosette = addCylinder(scene, {
      name: `Lever Rosette ${side}`,
      position: [knobX, KNOB_H, face * (DOOR_T / 2 + 0.008)],
      radius: 0.032, height: 0.016,
    });
    scene.nodes[rosette].rotationDeg = [90, 0, 0];
    scene.nodes[rosette].materialId = 'm2';
    scene.nodes[rosette].color = '#b8bcc0';
    parts.push(rosette);
    // Lever arm pointing back toward the hinge, offset from face.
    box(`Lever ${side}`,
      [knobX - s * 0.055, KNOB_H, face * (DOOR_T / 2 + 0.055)],
      [0.13, 0.022, 0.026], 'm2');
    box(`Lever Neck ${side}`,
      [knobX, KNOB_H, face * (DOOR_T / 2 + 0.03)],
      [0.026, 0.026, 0.05], 'm2');
  }
  const leaf = groupNodes(scene, parts);
  scene.nodes[leaf].name = 'Door Leaf';
  // Move leaf origin to the hinge axis, world positions unchanged.
  const delta = [hingeX, 0, 0]
    .map((c, i) => c - scene.nodes[leaf].position[i]);
  for (const id of parts) {
    scene.nodes[id].position = scene.nodes[id].position
      .map((c, i) => c - delta[i]);
  }
  scene.nodes[leaf].position = [hingeX, 0, 0];
  scene.nodes[leaf].rotationDeg = [0, s * angleDeg, 0];
  // Hinge barrels on the hinge axis (static).
  const hinges = [0.28, DOOR_H / 2, DOOR_H - 0.28].map((y, i) => {
    const id = addCylinder(scene, {
      name: `Hinge ${i + 1}`, position: [hingeX, y, 0],
      radius: 0.016, height: 0.11,
    });
    scene.nodes[id].materialId = 'm2';
    scene.nodes[id].color = '#b8bcc0';
    return id;
  });
  const root = groupNodes(scene, [leaf, ...hinges]);
  scene.nodes[root].name = 'Standard Door (ADA)';
  const rDelta = [0, 0, 0]
    .map((c, i) => c - scene.nodes[root].position[i]);
  for (const id of [leaf, ...hinges]) {
    scene.nodes[id].position = scene.nodes[id].position
      .map((c, i) => c - rDelta[i]);
  }
  scene.nodes[root].position = [0, 0, 0];
  return { scene, root };
};

const DOOR_VARIANTS = [
  ['Closed', {}],
  ['Slightly Open', { angleDeg: 15 }],
  ['Open Inward', { angleDeg: 90 }],
  ['Open Outward', { angleDeg: -90 }],
  ['Closed Hinge Right', { hingeRight: true }],
  ['Slightly Open Hinge Right', { hingeRight: true, angleDeg: 15 }],
  ['Open Inward Hinge Right', { hingeRight: true, angleDeg: 90 }],
  ['Open Outward Hinge Right', { hingeRight: true, angleDeg: -90 }],
];

const buildStandardDoor = () => {
  let item = null;
  for (const [name, opts] of DOOR_VARIANTS) {
    const { scene, root } = buildDoorScene(opts);
    item = item
      ? addVariantToLibraryItem(item, scene, root, name,
        { now: DOOR_STAMP })
      : createLibraryItem(scene, root, {
        id: 'standard-door-ada',
        name: 'Standard Door (ADA)',
        category: 'Doors',
        tags: 'door, ada, hinged, lever, 36x80, built-in',
        description: 'Standard ADA door slab 36in x 80in x 1.75in '
          + '(0.9144 x 2.032 x 0.0445 m), off-white, lever handle '
          + 'both sides at 36in, three hinge barrels, two-panel '
          + 'moulding. Origin at centre-bottom of closed footprint; '
          + 'slab width along X, thickness along Z. Variants cover '
          + 'closed / slightly open (15 deg) / open inward / open '
          + 'outward, hinge left and hinge right.',
      }, { variantName: name, now: DOOR_STAMP });
  }
  return item;
};

// --- Registry -------------------------------------------------

const BUILDERS = [buildStandardDoor];

let cache = null;
let cacheIds = null;

const generated = () => {
  if (!cache) {
    cache = BUILDERS.map((build) => build());
    cacheIds = new Set(cache.map((item) => item.metadata.id));
  }
  return cache;
};

// Fresh normalized copies on every call; generation runs once.
export const builtinLibraryItems = () => generated()
  .map((item) => normalizeLibraryItem(
    JSON.parse(JSON.stringify(item)),
  ));

export const isBuiltinLibraryItem = (itemOrId) => {
  const id = typeof itemOrId === 'string'
    ? itemOrId : itemOrId?.metadata?.id;
  if (!id) return false;
  generated();
  return cacheIds.has(id);
};

// Picker list: built-ins first, then the user's local items,
// with local duplicates of a built-in id shadowed.
export const withBuiltinLibraryItems = (localItems) => {
  const builtins = builtinLibraryItems();
  const builtinIds = new Set(
    builtins.map((item) => item.metadata.id),
  );
  return [
    ...builtins,
    ...(localItems ?? []).filter(
      (item) => !builtinIds.has(item.metadata.id),
    ),
  ];
};

// The user's own items (Export Pack scope).
export const userLibraryItems = (items) => (items ?? [])
  .filter((item) => !isBuiltinLibraryItem(item));
