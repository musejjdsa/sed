// Selection area measurement: horizontal coverage (footprint) and
// total surface area for an object / group / multi-selection, or
// the selected faces. Pure model layer — no DOM, no Three.js.
//
// Coverage is the union of the horizontal (XZ) projections of the
// up-facing triangles, so overlapping or stacked items count their
// shared footprint once (tatame mats laid edge to edge, or partly
// over each other, report the floor they actually cover). Surface
// area sums every triangle of the selected objects, so two
// overlapping solids still count both shells — it is a material /
// paint quantity, not a union quantity.
//
// When Mask / Intersection modifiers apply to a selected object,
// both quantities are measured twice: raw (the object as modelled)
// and applied ((target ∩ Intersections) − masks, exactly what a
// Rendered pane draws). The applied coverage is the headline
// number — mats clipped by a Room Space Intersection report the
// square footage inside the room, with the raw total beside it.

import { booleanMeshes } from './csg.js';
import { triangulateFace } from './mesh-data.js';
import {
  booleanModifiersApplyingTo, descendantsOf, intersectionSetsApplyingTo,
  isBooleanModifier, masksApplyingTo, meshInWorld, normalizeNodeSelection,
} from './scene-model.js';

const EPSILON = 1e-9;

// Signed XZ area of a projected polygon (shoelace).
const projectedArea = (polygon) => polygon.reduce((sum, [x, z], i) => {
  const [nextX, nextZ] = polygon[(i + 1) % polygon.length];
  return sum + x * nextZ - nextX * z;
}, 0) / 2;

// Where segments ab and cd cross (proper crossing only — shared
// endpoints and collinear overlaps need no extra slab boundary,
// their x coordinates are already vertices), or null.
const segmentCrossingX = (a, b, c, d) => {
  const r = [b[0] - a[0], b[1] - a[1]];
  const s = [d[0] - c[0], d[1] - c[1]];
  const denom = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(denom) < 1e-15) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / denom;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / denom;
  if (t <= EPSILON || t >= 1 - EPSILON || u <= EPSILON || u >= 1 - EPSILON) {
    return null;
  }
  return a[0] + t * r[0];
};

// Union area of projected [x, z] polygons (triangles in practice,
// any simple polygon works). Exact scanline integration: slab
// boundaries are every vertex x and every edge-crossing x, so
// inside a slab no edges cross and the union's z-extent varies
// linearly with x — sampling it at the slab midpoint and
// multiplying by the slab width is therefore exact, not an
// approximation. Overlapping, nested and stacked projections all
// count once; disjoint ones sum.
export const projectedUnionArea = (polygons) => {
  const polys = (polygons ?? [])
    .filter((polygon) => polygon?.length >= 3
      && Math.abs(projectedArea(polygon)) > 1e-12)
    .map((polygon) => ({
      points: polygon,
      minX: Math.min(...polygon.map(([x]) => x)),
      maxX: Math.max(...polygon.map(([x]) => x)),
    }));
  if (!polys.length) return 0;
  if (polys.length === 1) return Math.abs(projectedArea(polys[0].points));

  const critical = [];
  const segments = [];
  for (const { points } of polys) {
    points.forEach((point, i) => {
      const next = points[(i + 1) % points.length];
      critical.push(point[0]);
      segments.push({
        a: point, b: next,
        minX: Math.min(point[0], next[0]),
        maxX: Math.max(point[0], next[0]),
        minZ: Math.min(point[1], next[1]),
        maxZ: Math.max(point[1], next[1]),
      });
    });
  }
  // Edge crossings, swept by x so only overlapping x-ranges pair up.
  segments.sort((p, q) => p.minX - q.minX);
  let active = [];
  for (const segment of segments) {
    active = active.filter((other) => other.maxX > segment.minX + EPSILON);
    for (const other of active) {
      if (other.maxZ < segment.minZ - EPSILON
        || segment.maxZ < other.minZ - EPSILON) continue;
      const x = segmentCrossingX(segment.a, segment.b, other.a, other.b);
      if (x !== null) critical.push(x);
    }
    active.push(segment);
  }
  critical.sort((a, b) => a - b);
  const bounds = critical.filter(
    (x, i) => i === 0 || x - critical[i - 1] > 1e-10,
  );

  // z-interval a polygon covers at x (mid-slab, so x never lands
  // exactly on a vertex), or null when it does not span x.
  const intervalAt = ({ points }, x) => {
    let lo = Infinity;
    let hi = -Infinity;
    points.forEach(([x1, z1], i) => {
      const [x2, z2] = points[(i + 1) % points.length];
      if ((x1 < x && x2 > x) || (x2 < x && x1 > x)) {
        const z = z1 + ((x - x1) / (x2 - x1)) * (z2 - z1);
        lo = Math.min(lo, z);
        hi = Math.max(hi, z);
      }
    });
    return hi > lo ? [lo, hi] : null;
  };

  const byMinX = [...polys].sort((p, q) => p.minX - q.minX);
  let cursor = 0;
  let spanning = [];
  let total = 0;
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const width = bounds[i + 1] - bounds[i];
    if (width <= 1e-12) continue;
    const mid = (bounds[i] + bounds[i + 1]) / 2;
    while (cursor < byMinX.length && byMinX[cursor].minX < mid) {
      spanning.push(byMinX[cursor]);
      cursor += 1;
    }
    spanning = spanning.filter((poly) => poly.maxX > mid);
    const intervals = spanning
      .map((poly) => intervalAt(poly, mid))
      .filter(Boolean)
      .sort((p, q) => p[0] - q[0]);
    let covered = 0;
    let [start, end] = intervals[0] ?? [0, 0];
    for (const [lo, hi] of intervals.slice(1)) {
      if (lo > end) {
        covered += end - start;
        [start, end] = [lo, hi];
      } else {
        end = Math.max(end, hi);
      }
    }
    if (intervals.length) covered += end - start;
    total += covered * width;
  }
  return total;
};

// One triangle: true area, and its horizontal projection polygon
// when it faces up (normal +Y component) — or either way for a
// selected face, whose footprint counts even facing down.
const measureTriangles = (triangles, { absolute = false } = {}) => {
  let surface = 0;
  const projections = [];
  let coverageSum = 0;
  for (const [a, b, c] of triangles) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cross = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    const twiceArea = Math.hypot(...cross);
    if (twiceArea < 1e-15) continue;
    surface += twiceArea / 2;
    const normalY = cross[1] / twiceArea;
    if (absolute ? Math.abs(normalY) > EPSILON : normalY > EPSILON) {
      const polygon = [a, b, c].map(([x, , z]) => [x, z]);
      projections.push(polygon);
      coverageSum += Math.abs(projectedArea(polygon));
    }
  }
  return {
    surface,
    coverage: projectedUnionArea(projections),
    coverageSum,
  };
};

const meshTriangles = (mesh, faceIndices = null) => {
  const triangles = [];
  const faces = faceIndices ?? mesh.faces.map((_, index) => index);
  for (const faceIndex of faces) {
    const face = mesh.faces[faceIndex];
    if (!face) continue;
    for (const triangle of triangulateFace(mesh, face)) {
      triangles.push(triangle.map((vi) => mesh.vertices[vi]));
    }
  }
  return triangles;
};

// Boolean-applied triangles for one object: (target ∩ every
// Intersection set) − every mask, mirroring Rendered panes.
// Callers pass isolation-scoped modifier volume ids.
const appliedTriangles = (scene, world, masks, intersections, faceIndices) => {
  if (!masks.length && !intersections.length) return null;
  const result = booleanMeshes(world, {
    intersections: intersections.map(
      (set) => set.map((volumeId) => meshInWorld(scene, volumeId)),
    ),
    masks: masks.map((volumeId) => meshInWorld(scene, volumeId)),
  });
  const triangles = faceIndices
    ? result.triangles.filter((t) => faceIndices.has(t.faceIndex))
    : result.triangles;
  return triangles.map((t) => t.points);
};

// Last-result memo: the inspector re-renders on every scene /
// selection / units change, and a boolean pass over a large group
// (50 mats clipped by a room) is tens of milliseconds. The key is
// the exact world geometry measured, so any edit that could move
// a number changes the key and recomputes.
let memo = { key: null, result: null };

// Measure a selection: { nodes: [id], elements: [{kind, nodeId,
// index}] }. Face elements measure those faces; otherwise selected
// objects/groups expand to their descendant objects. Modifier
// volumes mixed into a larger selection are excluded (they are not
// drawn in Rendered panes; selecting one alone still measures it).
// Returns null when nothing measurable is selected, else:
//   { objectCount, faceCount (null for node selections),
//     hasModifiers, modifierNames, excludedModifierCount,
//     raw: {coverage, coverageSum, surface},
//     applied: {coverage, coverageSum, surface} }
// Areas are square metres; formatting is units.js formatArea.
export const selectionArea = (scene, selection, { isolatedIds = null } = {}) => {
  if (!scene?.nodes || !selection) return null;
  const faceElements = (selection.elements ?? [])
    .filter((element) => element.kind === 'face'
      && scene.nodes[element.nodeId]?.kind === 'object');
  const nodeIds = faceElements.length
    ? []
    : normalizeNodeSelection(scene, selection.nodes ?? []);

  // Expand to measurable objects: face mode groups faces per
  // object; node mode expands groups to descendant objects.
  const targets = []; // { id, faceIndices: Set|null }
  if (faceElements.length) {
    const byObject = new Map();
    for (const element of faceElements) {
      if (!byObject.has(element.nodeId)) byObject.set(element.nodeId, new Set());
      byObject.get(element.nodeId).add(element.index);
    }
    for (const [id, faceIndices] of byObject) targets.push({ id, faceIndices });
  } else {
    const seen = new Set();
    for (const nodeId of nodeIds) {
      for (const id of [nodeId, ...descendantsOf(scene, nodeId)]) {
        if (seen.has(id) || scene.nodes[id]?.kind !== 'object') continue;
        seen.add(id);
        targets.push({ id, faceIndices: null });
      }
    }
  }
  if (!targets.length) return null;

  let excludedModifierCount = 0;
  let measured = targets;
  if (!faceElements.length && targets.length > 1) {
    measured = targets.filter(({ id }) => !isBooleanModifier(scene, id));
    excludedModifierCount = targets.length - measured.length;
    if (!measured.length) measured = targets;
    else if (!excludedModifierCount) measured = targets;
  }

  const worlds = measured.map(({ id }) => meshInWorld(scene, id));
  // Applying modifiers per object, isolation-scoped like the
  // renderer (external volumes have vanished there). Resolved
  // once: each lookup scans the scene's modifier assignments.
  const inScope = (volumeId) => !isolatedIds || isolatedIds.has(volumeId);
  const applying = measured.map(({ id }) => ({
    masks: masksApplyingTo(scene, id).filter(inScope),
    intersections: intersectionSetsApplyingTo(scene, id)
      .map((set) => set.filter(inScope))
      .filter((set) => set.length),
  }));
  const key = JSON.stringify([
    measured.map(({ id, faceIndices }, i) => [
      id, faceIndices ? [...faceIndices].sort((a, b) => a - b) : null,
      applying[i].masks, applying[i].intersections,
    ]),
    worlds,
    [...new Set(applying.flatMap(
      ({ masks, intersections }) => [...masks, ...intersections.flat()],
    ))].sort().map((volumeId) => [
      volumeId, meshInWorld(scene, volumeId),
    ]),
    isolatedIds ? [...isolatedIds].sort() : null,
    excludedModifierCount,
  ]);
  if (memo.key === key) return memo.result;

  const absolute = faceElements.length > 0;
  const rawTriangles = [];
  const appliedTriangleList = [];
  const modifierNames = new Set();
  let hasModifiers = false;
  measured.forEach(({ id, faceIndices }, i) => {
    const world = worlds[i];
    const raw = meshTriangles(
      world, faceIndices ? [...faceIndices] : null,
    );
    rawTriangles.push(...raw);
    const applied = appliedTriangles(
      scene, world, applying[i].masks, applying[i].intersections,
      faceIndices,
    );
    if (applied) {
      hasModifiers = true;
      for (const modifier of booleanModifiersApplyingTo(scene, id)) {
        if (!isolatedIds
          || modifierVolumeInScope(scene, modifier, isolatedIds)) {
          modifierNames.add(modifier.name);
        }
      }
      appliedTriangleList.push(...applied);
    } else {
      appliedTriangleList.push(...raw);
    }
  });

  const result = {
    objectCount: measured.length,
    faceCount: faceElements.length || null,
    hasModifiers,
    modifierNames: [...modifierNames],
    excludedModifierCount,
    raw: measureTriangles(rawTriangles, { absolute }),
    applied: measureTriangles(appliedTriangleList, { absolute }),
  };
  memo = { key, result };
  return result;
};

// A modifier counts as in isolation scope when any of its volume
// objects is isolated (the renderer filters per volume object).
const modifierVolumeInScope = (scene, modifier, isolatedIds) => {
  if (modifier.kind === 'object') return isolatedIds.has(modifier.id);
  return descendantsOf(scene, modifier.id)
    .some((id) => isolatedIds.has(id));
};
