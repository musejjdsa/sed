// Add-primitive placement: a new Box/Sphere/Cylinder/Plane/Circle
// lands in the active pane's current view, not back at the origin
// when the user has panned/orbited somewhere else. The first add
// is centred in the view; successive adds step sideways along the
// view's right (screen-right in ortho, camera-right projected to
// the ground in Perspective) so they don't stack exactly, with
// the step shrunk to keep the whole 2m primitive inside the
// visible width when the view is narrow.
//
// Ground handling: solids rest on y = 0 (centre y = 1) and
// Plane/Circle lie on y = 0 whenever the ground is in view. When
// the view has moved away from the ground (an ortho pane panned
// up a tower, a Perspective target high above the floor), the
// primitive centres on the view instead — visible beats grounded.
// Ortho depth is preserved: the coordinate on the axis facing
// the viewer comes from the view centre untouched (Top view is
// the exception — its facing axis is height, and ground wins).
// Perspective places at the orbit target's x/z.
//
// Pure: the caller supplies the active pane description (see
// modeler-app's activePaneInfo) and a sequence number counting
// successive adds.

import { pointInView } from './duplicate-placement.js';

const finiteVector = (value) => (
  Array.isArray(value) && value.length === 3
  && value.every(Number.isFinite)
);

const normalized = (value) => {
  if (!finiteVector(value)) return null;
  const length = Math.hypot(...value);
  return length > 0 ? value.map((c) => c / length) : null;
};

// Horizontal (ground-plane) direction of a vector, normalized;
// null when the vector is vertical/invalid.
const horizontal = (value) => {
  if (!finiteVector(value)) return null;
  return normalized([value[0], 0, value[2]]);
};

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// Sideways slots for successive adds, in steps: centre first,
// then alternating right/left so a run of adds spreads around
// the view centre instead of marching out of frame.
export const ADD_PLACEMENT_SLOTS = [0, 1, -1, 2, -2];

// Desired step between successive adds: just over the 2m
// primitive width, so neighbours sit side by side.
const DESIRED_STEP = 2.2;

// Step that keeps the outermost slot's whole primitive (radius
// 1m) inside the visible width. Unknown width (minimal pane
// descriptions in tests) keeps a modest 1m step; a view narrower
// than the primitive centres every add (step 0) rather than
// pushing it out of frame.
const placementStep = (viewWidth, radius) => {
  if (!Number.isFinite(viewWidth) || viewWidth <= 0) return 1;
  const maxOffset = viewWidth / 2 - radius;
  if (maxOffset <= 0) return 0;
  const maxSlot = Math.max(...ADD_PLACEMENT_SLOTS.map(Math.abs));
  return Math.min(DESIRED_STEP, maxOffset / maxSlot);
};

// Y for an ortho side view (Front/Rear/Right/Left): rest on the
// ground when the grounded primitive intersects the visible
// height (clamped just enough to show it whole), otherwise
// centre on the view. A view shorter than the primitive centres
// it — it cannot fit either way.
const orthoSideY = (center, viewHeight, centerY, halfHeight) => {
  if (!Number.isFinite(viewHeight) || viewHeight <= 0) return centerY;
  const half = viewHeight / 2;
  if (viewHeight < halfHeight * 2) return center[1];
  const groundedVisible = centerY + halfHeight >= center[1] - half
    && centerY - halfHeight <= center[1] + half;
  if (!groundedVisible) return center[1];
  return clamp(
    centerY,
    center[1] - half + halfHeight,
    center[1] + half - halfHeight,
  );
};

// Position for a new primitive in the active pane described by
// `info`. `centerY` is the grounded centre height (1 for the
// 2m solids, 0 for Plane/Circle), `halfHeight` its vertical
// half-extent (0 for the flat primitives), `sequence` counts
// successive adds (0 = first, centred).
export const primitivePlacement = (info, {
  centerY = 1,
  halfHeight = 1,
  radius = 1,
  sequence = 0,
} = {}) => {
  const slot = ADD_PLACEMENT_SLOTS[
    ((Math.trunc(sequence) % ADD_PLACEMENT_SLOTS.length)
      + ADD_PLACEMENT_SLOTS.length) % ADD_PLACEMENT_SLOTS.length
  ];
  const center = finiteVector(info?.center) ? info.center : null;
  if (!center) {
    // No pane description (standalone/test use): origin, grounded,
    // successive adds still stepping sideways.
    return [slot * placementStep(null, radius), centerY, 0];
  }
  const step = placementStep(info.viewWidth, radius);
  const offset = slot * step;

  if (info.view === 'perspective') {
    const right = horizontal(info.cameraRight) ?? [1, 0, 0];
    const at = (y, sideways) => [
      center[0] + right[0] * sideways,
      y,
      center[2] + right[2] * sideways,
    ];
    // Grounded at the orbit target's x/z when that point is in
    // the frustum; otherwise at the target's height. A sideways
    // step that would leave the frustum falls back to centred —
    // in view beats not stacking.
    const grounded = at(centerY, offset);
    if (pointInView(grounded, info)) return grounded;
    const groundedCentred = at(centerY, 0);
    if (offset !== 0 && pointInView(groundedCentred, info)) {
      return groundedCentred;
    }
    const raised = at(center[1], offset);
    if (pointInView(raised, info) !== false) return raised;
    return at(center[1], 0);
  }

  const u = normalized(info.u) ?? [1, 0, 0];
  const right = horizontal(u) ?? [1, 0, 0];
  // Start from the view centre so the facing-axis (depth)
  // coordinate is preserved, step along screen-right, then set
  // the height: Top view always grounds (height is its depth
  // axis); side views ground when the ground is in frame.
  const position = [
    center[0] + right[0] * offset,
    centerY,
    center[2] + right[2] * offset,
  ];
  if (info.view !== 'top') {
    position[1] = orthoSideY(center, info.viewHeight, centerY, halfHeight);
  }
  return position;
};
