// Walkthrough mode (View > Walkthrough, Alt+W): first-person
// physics over the scene's own geometry — pure model, no DOM,
// no Three.js, unit-tested. modeler-app owns pointer lock, keys
// and the camera; this module owns where the player is.
//
// The player is a vertical capsule approximated as a cylinder:
// `position` is the feet. At player scale 1 the radius is
// WALK_RADIUS, total height WALK_HEIGHT and eye WALK_EYE_HEIGHT
// (1.7m); every dimension, speed, gravity and jump scales in
// proportion, so a 1/10-scale building gets a 1/10-scale player
// (eye 0.17m, step 0.045m). Collision runs
// against the triangulated world-space faces of every
// effectively-On object (Ghost/Off pass through, reference
// planes are editor aids and never collide, mask/Intersection
// objects are modifiers and do not collide — their targets
// collide raw, so Bake Mask/Intersection first if the boolean
// result should be walkable). Under
// isolation only the isolated set collides, matching what
// renders. The editor ground plane (y = 0) is solid too, so an
// empty scene still has somewhere to stand.
//
// Resolution is deliberately arcade-simple, in three parts per
// substep: horizontal circle-vs-triangle-projection push-out
// for wall-like faces (stepping onto anything at most
// WALK_STEP_HEIGHT above the feet instead of colliding with
// it), a downward support search for floors/ramps (snap down
// small drops while grounded, land when falling onto one), and
// a ceiling clamp for downward faces. Fly mode (F while
// walking) skips gravity and collision entirely — it is the
// escape hatch for inspecting from inside geometry.

import { transformPoint } from './mat4.js';
import { triangulateFace } from './mesh-data.js';
import { isBooleanModifier, worldMatrix } from './scene-model.js';
import { effectiveVisibility } from './visibility.js';
import { isolationDisplayVisibility } from './isolation.js';
import { formatLength } from './units.js';

export const WALK_EYE_HEIGHT = 1.7;
export const WALK_HEIGHT = 1.8;
export const WALK_RADIUS = 0.35;
export const WALK_STEP_HEIGHT = 0.45;
export const WALK_SPEED = 4.2;
export const WALK_SPRINT_SPEED = 7.5;
export const WALK_FLY_SPEED = 8;
export const WALK_GRAVITY = 22;
export const WALK_JUMP_SPEED = 7;
export const DEFAULT_WALK_SCALE = 1;
export const MIN_WALK_SCALE = 0.001;
export const MAX_WALK_SCALE = 100;
// The standard player Reset returns to: 1.8m tall, eye at 1.7m.
// A custom height is just another way to name the scale
// (height / 1.8m), so presets, the numeric scale and the height
// field can never disagree.
export const DEFAULT_WALK_HEIGHT = WALK_HEIGHT;
export const DEFAULT_WALK_EYE_HEIGHT = WALK_EYE_HEIGHT;
export const MIN_WALK_HEIGHT = WALK_HEIGHT * MIN_WALK_SCALE;
export const MAX_WALK_HEIGHT = WALK_HEIGHT * MAX_WALK_SCALE;
// HUD/settings presets: architectural model scales plus larger
// players for miniature scenes. [ / ] step through these.
export const WALK_SCALE_PRESETS = Object.freeze([
  0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10,
]);
const TERMINAL_FALL = 30;
const MAX_SUBSTEP = 1 / 240;
const EPS = 1e-6;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finiteOr = (value, fallback) => (
  Number.isFinite(value) ? value : fallback
);

// Player scale is editor state persisted with the layout.
// Junk/non-positive values mean full size; extremes clamp so a
// corrupt layout can never make physics unusable.
export const normalizeWalkScale = (value) => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? clamp(value, MIN_WALK_SCALE, MAX_WALK_SCALE)
    : DEFAULT_WALK_SCALE
);

// Custom player height in metres, clamped to the same range the
// scale allows. Junk/non-positive means the standard height.
export const normalizeWalkHeight = (value) => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
    ? clamp(value, MIN_WALK_HEIGHT, MAX_WALK_HEIGHT)
    : DEFAULT_WALK_HEIGHT
);

// Height <-> scale: the one conversion both directions use, so
// setting a height, picking a preset and typing a scale all land
// on the same player.
export const walkHeightForScale = (scale) => (
  WALK_HEIGHT * normalizeWalkScale(scale)
);

export const walkScaleForHeight = (height) => (
  normalizeWalkHeight(height) / WALK_HEIGHT
);

// Every player dimension/rate at `scale`, proportional to the
// full-size constants above. Gravity and jump velocity scale
// too, so jump height scales while jump duration stays put.
export const walkDimensions = (scale = DEFAULT_WALK_SCALE) => {
  const playerScale = normalizeWalkScale(scale);
  return {
    scale: playerScale,
    eyeHeight: WALK_EYE_HEIGHT * playerScale,
    height: WALK_HEIGHT * playerScale,
    radius: WALK_RADIUS * playerScale,
    stepHeight: WALK_STEP_HEIGHT * playerScale,
    speed: WALK_SPEED * playerScale,
    sprintSpeed: WALK_SPRINT_SPEED * playerScale,
    flySpeed: WALK_FLY_SPEED * playerScale,
    gravity: WALK_GRAVITY * playerScale,
    jumpSpeed: WALK_JUMP_SPEED * playerScale,
    terminalFall: TERMINAL_FALL * playerScale,
  };
};

const trimNumber = (value) => String(Number(value.toFixed(6)));

// Human scale label: 0.1 -> "1/10", 0.25 -> "1/4", 2 -> "2x",
// arbitrary values -> "0.3x".
export const formatWalkScale = (scale) => {
  const playerScale = normalizeWalkScale(scale);
  if (playerScale < 1) {
    const denominator = 1 / playerScale;
    if (Math.abs(denominator - Math.round(denominator)) < 1e-9) {
      return `1/${Math.round(denominator)}`;
    }
  }
  return `${trimNumber(playerScale)}x`;
};

// Height and eye height read in the current unit system
// (1.8m / 1.7m metric, ft/in imperial); scale itself is
// unitless. Naming the height keeps a custom height visible in
// the HUD, not just its derived scale.
export const walkScaleLabel = (scale, unitSystem = 'metric') => {
  const dims = walkDimensions(scale);
  const length = (value) => (unitSystem === 'imperial'
    ? formatLength(value, unitSystem)
    : `${trimNumber(value)}m`);
  return `Player ${formatWalkScale(dims.scale)} · `
    + `height ${length(dims.height)} (eye ${length(dims.eyeHeight)})`;
};

// Next preset in `direction` (+1 larger, -1 smaller). From an
// arbitrary scale this lands on the nearest preset that way;
// at either end it stays.
export const stepWalkScalePreset = (scale, direction) => {
  const playerScale = normalizeWalkScale(scale);
  if (direction > 0) {
    return WALK_SCALE_PRESETS.find(
      (preset) => preset > playerScale + 1e-12,
    ) ?? playerScale;
  }
  if (direction < 0) {
    return [...WALK_SCALE_PRESETS].reverse().find(
      (preset) => preset < playerScale - 1e-12,
    ) ?? playerScale;
  }
  return playerScale;
};

// --- collision geometry -----------------------------------------------------

const triangleNormal = ([a, b, c]) => {
  const ux = b[0] - a[0]; const uy = b[1] - a[1]; const uz = b[2] - a[2];
  const vx = c[0] - a[0]; const vy = c[1] - a[1]; const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  return length > EPS ? [nx / length, ny / length, nz / length] : null;
};

// World-space collision triangles for the scene as it displays:
// On objects only (isolation-aware), boolean modifiers and
// reference planes excluded. Each triangle carries its AABB for the
// broadphase checks in the solver.
export const collectWalkTriangles = (scene, isolation = null) => {
  const triangles = [];
  for (const node of Object.values(scene?.nodes ?? {})) {
    if (node.kind !== 'object' || !node.mesh) continue;
    // A mask/Intersection (or a volume object inside a modifier
    // group) is a modifier, not a solid; a dangling assignment is
    // an ordinary object again.
    if (isBooleanModifier(scene, node.id)) continue;
    const display = isolationDisplayVisibility(
      scene, isolation, node.id, effectiveVisibility(scene, node.id),
    );
    if (display !== 'on') continue;
    const matrix = worldMatrix(scene, node.id);
    const world = node.mesh.vertices.map(
      (vertex) => transformPoint(matrix, vertex),
    );
    for (const face of node.mesh.faces) {
      for (const indices of triangulateFace(node.mesh, face)) {
        const points = indices.map((index) => world[index]);
        if (points.some((point) => !point)) continue;
        const normal = triangleNormal(points);
        if (!normal) continue;
        triangles.push({
          points,
          normal,
          nodeId: node.id,
          min: [0, 1, 2].map((axis) => Math.min(
            ...points.map((point) => point[axis]),
          )),
          max: [0, 1, 2].map((axis) => Math.max(
            ...points.map((point) => point[axis]),
          )),
        });
      }
    }
  }
  return triangles;
};

// Height of a triangle's plane over (x, z), or null when the
// point is outside its XZ projection (or the face is vertical).
const surfaceYAt = (triangle, x, z) => {
  const [a, b, c] = triangle.points;
  const denominator = (b[2] - c[2]) * (a[0] - c[0])
    + (c[0] - b[0]) * (a[2] - c[2]);
  if (Math.abs(denominator) < EPS) return null;
  const wa = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2]))
    / denominator;
  const wb = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2]))
    / denominator;
  const wc = 1 - wa - wb;
  if (wa < -1e-9 || wb < -1e-9 || wc < -1e-9) return null;
  return wa * a[1] + wb * b[1] + wc * c[1];
};

// Highest walkable surface at (x, z) at or below `ceilingY`
// (floors and ramps: upward normals), sampling the centre plus
// four points near the capsule rim so standing half-on an edge
// still supports. The editor ground plane counts when the
// player is at/above it. Returns -Infinity when nothing holds.
export const walkSupportY = (triangles, x, z, ceilingY, scale = 1) => {
  const { radius } = walkDimensions(scale);
  let support = ceilingY >= 0 ? 0 : -Infinity;
  const offsets = [
    [0, 0],
    [radius * 0.7, 0], [-radius * 0.7, 0],
    [0, radius * 0.7], [0, -radius * 0.7],
  ];
  for (const triangle of triangles) {
    if (triangle.normal[1] < 0.45) continue;
    if (triangle.min[1] > ceilingY) continue;
    if (x < triangle.min[0] - radius
      || x > triangle.max[0] + radius
      || z < triangle.min[2] - radius
      || z > triangle.max[2] + radius) continue;
    for (const [dx, dz] of offsets) {
      const y = surfaceYAt(triangle, x + dx, z + dz);
      if (y !== null && y <= ceilingY + EPS && y > support) support = y;
    }
  }
  return support;
};

// Closest point on a 2D segment; returns [x, z, distance²].
const closestOnSegment2D = (px, pz, [ax, az], [bx, bz]) => {
  const dx = bx - ax; const dz = bz - az;
  const lengthSq = dx * dx + dz * dz;
  const t = lengthSq > EPS
    ? clamp(((px - ax) * dx + (pz - az) * dz) / lengthSq, 0, 1)
    : 0;
  const x = ax + dx * t; const z = az + dz * t;
  return [x, z, (px - x) ** 2 + (pz - z) ** 2];
};

const pointInTriangle2D = (px, pz, points) => {
  const sign = ([ax, az], [bx, bz]) => (px - bx) * (az - bz) - (ax - bx) * (pz - bz);
  const d1 = sign(points[0], points[1]);
  const d2 = sign(points[1], points[2]);
  const d3 = sign(points[2], points[0]);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
};

// Push the capsule centre (x, z) out of one wall-like triangle's
// XZ projection. Returns the corrected [x, z], or null when the
// capsule does not touch it. A centre already inside the
// projection exits across its nearest edge.
const pushOutOfTriangle = (triangle, x, z, feetY, dims) => {
  // Step-up: anything whose top is within a step of the feet is
  // climbed, not collided with. Lintels above the head pass.
  if (triangle.max[1] <= feetY + dims.stepHeight) return null;
  if (triangle.min[1] >= feetY + dims.height - 0.05 * dims.scale) return null;
  if (x < triangle.min[0] - dims.radius
    || x > triangle.max[0] + dims.radius
    || z < triangle.min[2] - dims.radius
    || z > triangle.max[2] + dims.radius) return null;
  const projected = triangle.points.map(([px, , pz]) => [px, pz]);
  let nearest = null;
  for (let edge = 0; edge < 3; edge += 1) {
    const candidate = closestOnSegment2D(
      x, z, projected[edge], projected[(edge + 1) % 3],
    );
    if (!nearest || candidate[2] < nearest[2]) nearest = candidate;
  }
  const [closestX, closestZ, distanceSq] = nearest;
  if (pointInTriangle2D(x, z, projected)) {
    // Inside: leave across the nearest edge, ending one radius
    // beyond it. Direction is centre -> closest edge point.
    const distance = Math.sqrt(distanceSq);
    if (distance < EPS) {
      // Dead centre of a degenerate projection: use the face
      // normal's horizontal part.
      const [nx, , nz] = triangle.normal;
      const length = Math.hypot(nx, nz);
      if (length < EPS) return null;
      return [
        x + (nx / length) * dims.radius,
        z + (nz / length) * dims.radius,
      ];
    }
    const push = (distance + dims.radius) / distance;
    return [x + (closestX - x) * push, z + (closestZ - z) * push];
  }
  if (distanceSq >= dims.radius * dims.radius) return null;
  const distance = Math.sqrt(distanceSq);
  if (distance < EPS) return null;
  const push = (dims.radius - distance) / distance;
  return [x + (x - closestX) * push, z + (z - closestZ) * push];
};

const resolveHorizontal = (triangles, position, dims) => {
  let [x, feetY, z] = position;
  for (let pass = 0; pass < 3; pass += 1) {
    let moved = false;
    for (const triangle of triangles) {
      // Floors/ceilings are the support/ceiling solvers' job;
      // walls and steep slopes push horizontally.
      if (Math.abs(triangle.normal[1]) > 0.7) continue;
      const corrected = pushOutOfTriangle(triangle, x, z, feetY, dims);
      if (corrected) {
        [x, z] = corrected;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return [x, feetY, z];
};

// Lowest downward face the head is about to cross, for the
// ceiling clamp. Measured from the head height before this
// substep's vertical move, so a head already past the surface
// plane still clamps instead of tunnelling through.
const ceilingYAt = (triangles, x, z, previousHeadY) => {
  let ceiling = Infinity;
  for (const triangle of triangles) {
    if (triangle.normal[1] > -0.45) continue;
    if (triangle.max[1] < previousHeadY) continue;
    const y = surfaceYAt(triangle, x, z);
    if (y !== null && y >= previousHeadY - EPS && y < ceiling) ceiling = y;
  }
  return ceiling;
};

// --- player state -----------------------------------------------------------

// Yaw 0 faces -Z; positive yaw turns toward +X (mouse right).
export const walkForward = (yaw) => [Math.sin(yaw), 0, -Math.cos(yaw)];
export const walkRight = (yaw) => [Math.cos(yaw), 0, Math.sin(yaw)];
export const walkLookDirection = (yaw, pitch) => {
  const [fx, , fz] = walkForward(yaw);
  const cosPitch = Math.cos(pitch);
  return [fx * cosPitch, Math.sin(pitch), fz * cosPitch];
};
export const walkEyePosition = (state) => [
  state.position[0],
  state.position[1] + walkDimensions(state.scale).eyeHeight,
  state.position[2],
];

// Player box for the non-walkthrough panes while walking: the
// capsule as a box — diameter (2 × radius) wide/deep, full
// player height, feet at `position`, turned to the player's
// yaw — plus a nose arrow at eye height pointing the facing
// way (horizontal; pitch does not tilt it, so Top view reads
// the heading cleanly). Pure geometry: three-view draws it as
// an overlay only, never a scene node, so it cannot be picked,
// saved or exported. Corners are ordered bottom ring then top
// ring, each front-right, front-left, back-left, back-right
// in player space (front = facing).
export const WALK_PLAYER_COLOR = '#ff3860';
export const walkPlayerBox = (state) => {
  const dims = walkDimensions(state.scale);
  const forward = walkForward(state.yaw);
  const right = walkRight(state.yaw);
  const [x, feetY, z] = state.position;
  const at = (rightOffset, upOffset, forwardOffset) => [
    x + right[0] * rightOffset + forward[0] * forwardOffset,
    feetY + upOffset,
    z + right[2] * rightOffset + forward[2] * forwardOffset,
  ];
  const r = dims.radius;
  const ring = (upOffset) => [
    at(r, upOffset, r), at(-r, upOffset, r),
    at(-r, upOffset, -r), at(r, upOffset, -r),
  ];
  const noseLength = 0.5 * dims.scale;
  return {
    position: [...state.position],
    center: [x, feetY + dims.height / 2, z],
    size: [2 * r, dims.height, 2 * r],
    radius: r,
    height: dims.height,
    eyeHeight: dims.eyeHeight,
    eye: walkEyePosition(state),
    yaw: state.yaw,
    forward,
    right,
    corners: [...ring(0), ...ring(dims.height)],
    edges: [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ],
    noseBase: at(0, dims.eyeHeight, r),
    noseTip: at(0, dims.eyeHeight, r + noseLength),
    noseLength,
  };
};

export const createWalkthrough = ({
  position = [0, 0, 0], yaw = 0, pitch = 0, fly = false,
  scale = DEFAULT_WALK_SCALE,
} = {}) => ({
  position: [...position],
  spawn: [...position],
  velocityY: 0,
  yaw,
  pitch: clamp(pitch, -1.45, 1.45),
  grounded: false,
  fly: Boolean(fly),
  scale: normalizeWalkScale(scale),
});

// Rescale mid-walk: feet stay exactly where they are, vertical
// velocity rescales with the player so a jump/fall keeps its
// shape. Growing inside tight geometry is left to the normal
// push-out/support solvers on the next step (fly escapes).
export const setWalkScale = (state, scale) => {
  const next = normalizeWalkScale(scale);
  if (next !== state.scale) {
    state.velocityY *= next / normalizeWalkScale(state.scale);
    state.scale = next;
  }
  return state;
};

export const applyWalkLook = (state, dxPx, dyPx, sensitivity = 0.0025) => {
  state.yaw += dxPx * sensitivity;
  state.pitch = clamp(state.pitch - dyPx * sensitivity, -1.45, 1.45);
  return state;
};

export const setWalkFly = (state, fly) => {
  state.fly = Boolean(fly);
  state.velocityY = 0;
  state.grounded = false;
  return state;
};

// Is a point inside a closed solid? Ray-parity per object
// (slightly off-axis ray so edge/vertex hits are rare). Open
// shells answer best-effort. Spawn uses this: the centre of a
// solid block is inside no single face's projection, so the
// push-out test alone would call it clear.
const pointInSolid = (triangles, point) => {
  const direction = [1, 0.013, 0.007];
  const byNode = new Map();
  for (const triangle of triangles) {
    if (!byNode.has(triangle.nodeId)) byNode.set(triangle.nodeId, []);
    byNode.get(triangle.nodeId).push(triangle);
  }
  for (const solid of byNode.values()) {
    let crossings = 0;
    for (const { points: [a, b, c] } of solid) {
      const e1 = b.map((value, axis) => value - a[axis]);
      const e2 = c.map((value, axis) => value - a[axis]);
      const p = [
        direction[1] * e2[2] - direction[2] * e2[1],
        direction[2] * e2[0] - direction[0] * e2[2],
        direction[0] * e2[1] - direction[1] * e2[0],
      ];
      const determinant = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
      if (Math.abs(determinant) < EPS) continue;
      const inverse = 1 / determinant;
      const t = point.map((value, axis) => value - a[axis]);
      const u = (t[0] * p[0] + t[1] * p[1] + t[2] * p[2]) * inverse;
      if (u < 0 || u > 1) continue;
      const q = [
        t[1] * e1[2] - t[2] * e1[1],
        t[2] * e1[0] - t[0] * e1[2],
        t[0] * e1[1] - t[1] * e1[0],
      ];
      const v = (direction[0] * q[0] + direction[1] * q[1]
        + direction[2] * q[2]) * inverse;
      if (v < 0 || u + v > 1) continue;
      const distance = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2])
        * inverse;
      if (distance > EPS) crossings += 1;
    }
    if (crossings % 2 === 1) return true;
  }
  return false;
};

// Is there room for the capsule with feet at (x, feetY, z)?
const capsuleClear = (triangles, x, feetY, z, dims) => {
  if (pointInSolid(triangles, [x, feetY + dims.height / 2, z])) {
    return false;
  }
  const [cx, , cz] = resolveHorizontal(triangles, [x, feetY, z], dims);
  return Math.hypot(cx - x, cz - z) < 0.01 * dims.scale;
};

// Pick a spawn: the perspective camera's target first (feet on
// whatever supports it, facing the way the camera was looking),
// then the origin, then rings of offsets around the target /
// scene centre until the capsule fits. `bounds` is
// {min:[x,y,z], max:[x,y,z]} or null for an empty scene.
export const chooseWalkSpawn = (triangles, {
  cameraPosition = null, cameraTarget = null, bounds = null,
  scale = DEFAULT_WALK_SCALE,
} = {}) => {
  const dims = walkDimensions(scale);
  const centre = bounds
    ? bounds.min.map((value, axis) => (value + bounds.max[axis]) / 2)
    : [0, 0, 0];
  const target = cameraTarget ?? centre;
  const facing = cameraPosition
    ? [target[0] - cameraPosition[0], 0, target[2] - cameraPosition[2]]
    : [centre[0] - target[0], 0, centre[2] - target[2]];
  const yawFor = (from) => {
    const dx = (cameraPosition ? facing[0] : centre[0] - from[0]);
    const dz = (cameraPosition ? facing[2] : centre[2] - from[2]);
    return Math.hypot(dx, dz) > EPS ? Math.atan2(dx, -dz) : 0;
  };
  const candidates = [[target[0], target[2]], [0, 0], [centre[0], centre[2]]];
  for (const radius of [1.5, 3, 5, 8, 12].map((r) => r * dims.scale)) {
    for (let step = 0; step < 8; step += 1) {
      const angle = (step / 8) * Math.PI * 2;
      candidates.push([
        target[0] + Math.cos(angle) * radius,
        target[2] + Math.sin(angle) * radius,
      ]);
    }
  }
  for (const [x, z] of candidates) {
    // Feet on the highest support at/below the target height
    // (plus a step), so spawning over a floor lands on it
    // instead of falling — but never on a roof above the
    // target the camera was looking at.
    const ceiling = target[1] + dims.stepHeight;
    const support = walkSupportY(triangles, x, z, ceiling, dims.scale);
    const feetY = Number.isFinite(support) ? support : 0;
    if (capsuleClear(triangles, x, feetY, z, dims)) {
      return { position: [x, feetY, z], yaw: yawFor([x, feetY, z]) };
    }
  }
  return { position: [target[0], 0, target[2]], yaw: yawFor(target) };
};

// Advance the player. `input` is {forward, strafe, up} in
// -1..1 (forward/strafe relative to yaw; up is fly-only),
// plus jump/sprint booleans. Mutates and returns `state`.
export const stepWalkthrough = (state, input, dtSeconds, triangles) => {
  const dt = clamp(finiteOr(dtSeconds, 0), 0, 0.1);
  if (!dt) return state;
  const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP));
  const subDt = dt / steps;
  for (let step = 0; step < steps; step += 1) {
    stepOnce(state, input ?? {}, subDt, triangles ?? []);
  }
  // Fell out of the world (no ground under a below-zero scene):
  // return to spawn rather than falling forever.
  if (state.position[1] < -100) {
    state.position = [...state.spawn];
    state.velocityY = 0;
    state.grounded = false;
  }
  return state;
};

const stepOnce = (state, input, dt, triangles) => {
  const dims = walkDimensions(state.scale);
  const forwardInput = clamp(finiteOr(input.forward, 0), -1, 1);
  const strafeInput = clamp(finiteOr(input.strafe, 0), -1, 1);
  const upInput = clamp(finiteOr(input.up, 0), -1, 1);
  const speed = (state.fly ? dims.flySpeed : dims.speed)
    * (input.sprint
      ? (state.fly ? 2 : dims.sprintSpeed / dims.speed)
      : 1);
  const [fx, , fz] = walkForward(state.yaw);
  const [rx, , rz] = walkRight(state.yaw);

  if (state.fly) {
    const look = walkLookDirection(state.yaw, state.pitch);
    let wish = [
      look[0] * forwardInput + rx * strafeInput,
      look[1] * forwardInput + upInput,
      look[2] * forwardInput + rz * strafeInput,
    ];
    const length = Math.hypot(...wish);
    if (length > 1) wish = wish.map((value) => value / length);
    state.position = state.position.map(
      (value, axis) => value + wish[axis] * speed * dt,
    );
    state.velocityY = 0;
    state.grounded = false;
    return;
  }

  // Horizontal move, then push out of walls. Wish direction is
  // yaw-relative and normalized so diagonals are not faster.
  let wishX = fx * forwardInput + rx * strafeInput;
  let wishZ = fz * forwardInput + rz * strafeInput;
  const wishLength = Math.hypot(wishX, wishZ);
  if (wishLength > 1) {
    wishX /= wishLength;
    wishZ /= wishLength;
  }
  const previousFeetY = state.position[1];
  state.position[0] += wishX * speed * dt;
  state.position[2] += wishZ * speed * dt;
  state.position = resolveHorizontal(triangles, state.position, dims);

  // Vertical: jump, gravity, then land/snap onto support.
  if (input.jump && state.grounded) {
    state.velocityY = dims.jumpSpeed;
    state.grounded = false;
  }
  state.velocityY = Math.max(
    state.velocityY - dims.gravity * dt, -dims.terminalFall,
  );
  state.position[1] += state.velocityY * dt;

  // Ceiling clamp before landing, so a jump into a lintel
  // stops at its underside instead of tunnelling into support.
  if (state.velocityY > 0) {
    const headY = state.position[1] + dims.height;
    const ceiling = ceilingYAt(
      triangles, state.position[0], state.position[2],
      previousFeetY + dims.height,
    );
    if (Number.isFinite(ceiling) && headY > ceiling) {
      state.position[1] = ceiling - dims.height;
      state.velocityY = 0;
    }
  }

  // Support may be up to a step above the previous feet (stairs,
  // kerbs) while grounded; while airborne only surfaces the
  // feet have reached count, so jumping beside a ledge does not
  // teleport onto it.
  const supportCeiling = previousFeetY
    + (state.grounded ? dims.stepHeight : 0.02 * dims.scale);
  const support = walkSupportY(
    triangles, state.position[0], state.position[2], supportCeiling,
    dims.scale,
  );
  if (Number.isFinite(support) && state.position[1] <= support + EPS) {
    state.position[1] = support;
    state.velocityY = 0;
    state.grounded = true;
  } else if (state.grounded
    && Number.isFinite(support)
    && previousFeetY - support <= dims.stepHeight) {
    // Walked down a small drop: stay glued to the ground.
    state.position[1] = support;
    state.velocityY = 0;
    state.grounded = true;
  } else {
    state.grounded = false;
  }
};
