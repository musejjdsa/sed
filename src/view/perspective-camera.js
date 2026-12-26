// Perspective-camera overlay geometry for ortho panes: where each
// Perspective pane's camera sits, which way it looks, and the
// frustum cone between the camera and its orbit target. Pure
// math, no Three.js — three-view.js turns the segments/corners
// into line/mesh overlays; unit-tested in
// tests/perspective-camera.test.js.
//
// The drawn frustum ends at the orbit-target plane rather than
// the camera's far plane (400m): the cone then shows the actual
// view angle and the framed subject distance without dwarfing
// the ortho pane. A smaller near rectangle marks the camera end
// of the cone.

const isFiniteNumber = (value) => typeof value === 'number'
  && Number.isFinite(value);
const isVec3 = (value) => Array.isArray(value) && value.length === 3
  && value.every(isFiniteNumber);
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const sub = (a, b) => a.map((c, axis) => c - b[axis]);
const add = (a, b) => a.map((c, axis) => c + b[axis]);
const scale = (v, factor) => v.map((c) => c * factor);
const dot = (a, b) => a.reduce((sum, c, axis) => sum + c * b[axis], 0);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (v) => {
  const length = Math.hypot(...v);
  return length > 1e-12 ? scale(v, 1 / length) : null;
};

// Distinct from the accent selection orange, normal-arrow green,
// and pivot magenta. Multiple Perspective panes cycle the blue
// family; their labels carry the pane number too.
export const PERSPECTIVE_CAMERA_COLORS = Object.freeze([
  '#22d3ee', '#38bdf8', '#818cf8', '#2dd4bf',
]);

export const perspectiveCameraColor = (index) => (
  PERSPECTIVE_CAMERA_COLORS[
    ((index % PERSPECTIVE_CAMERA_COLORS.length)
      + PERSPECTIVE_CAMERA_COLORS.length)
      % PERSPECTIVE_CAMERA_COLORS.length
  ]
);

// Normalize one Perspective pane's camera state into the plain
// descriptor the overlay consumes, or null when unusable.
// `paneId` is the 0-based pane index; the label is 1-based to
// match how a person counts the panes on screen.
export const perspectiveCameraState = (input) => {
  const { paneId, position, target, fov, aspect } = input ?? {};
  if (!Number.isInteger(paneId) || paneId < 0) return null;
  if (!isVec3(position) || !isVec3(target)) return null;
  if (!isFiniteNumber(fov) || !isFiniteNumber(aspect)) return null;
  const distance = Math.hypot(...sub(target, position));
  if (!(distance > 1e-9)) return null;
  return {
    paneId,
    label: `Perspective · Pane ${paneId + 1}`,
    position: [...position],
    target: [...target],
    // The rig uses a sane 45° / pane aspect; clamp anyway so a
    // junk descriptor can never produce an inverted frustum.
    fov: clamp(fov, 1, 179),
    aspect: clamp(aspect, 0.01, 100),
    distance,
  };
};

// Descriptors for every Perspective pane in `entries`
// ({ paneId, viewType, position, target, fov, aspect }), in pane
// order. Ortho panes never contribute — a pane does not draw
// its own camera, and ortho cameras have no frustum to show.
export const perspectiveCameraDescriptors = (entries) => (
  (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry?.viewType === 'perspective')
    .map((entry) => perspectiveCameraState(entry))
    .filter(Boolean)
);

// Frustum geometry for one descriptor: orthonormal camera basis
// (forward/right/up), near + target-plane corner rectangles,
// and flat line-segment positions [x,y,z, x,y,z, ...] for the
// cone edges, both rectangles, and the centre view-direction
// line (camera -> orbit target). Null for a junk descriptor.
export const perspectiveCameraFrustum = (descriptor) => {
  const state = perspectiveCameraState(descriptor ?? {});
  if (!state) return null;
  const { position, target, fov, aspect, distance } = state;
  const forward = normalize(sub(target, position));
  // World Y is camera up; looking straight up/down makes that
  // degenerate, so fall back to world Z for the basis only.
  const worldUp = Math.abs(dot(forward, [0, 1, 0])) > 0.999
    ? [0, 0, 1]
    : [0, 1, 0];
  const right = normalize(cross(forward, worldUp));
  const up = normalize(cross(right, forward));
  if (!forward || !right || !up) return null;

  const tanHalfFov = Math.tan((fov * Math.PI) / 360);
  // Near rectangle: close enough to read as the camera end of
  // the cone, never past a third of the way to the target.
  const nearDistance = clamp(distance * 0.08, Math.min(0.25, distance / 3),
    distance / 3);
  const cornersAt = (depth) => {
    const centre = add(position, scale(forward, depth));
    const halfHeight = tanHalfFov * depth;
    const halfWidth = halfHeight * aspect;
    // Top-left, top-right, bottom-right, bottom-left in camera
    // space, so rectangle segments join consecutive corners.
    return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => add(
      centre,
      add(scale(right, x * halfWidth), scale(up, y * halfHeight)),
    ));
  };
  const nearCorners = cornersAt(nearDistance);
  const farCorners = cornersAt(distance);

  const positions = [];
  const pushSegment = (a, b) => positions.push(...a, ...b);
  // Cone edges: camera position out to each target-plane corner
  // (these pass through the near corners on the way).
  for (const corner of farCorners) pushSegment(position, corner);
  // Near + far rectangles.
  for (const corners of [nearCorners, farCorners]) {
    corners.forEach((corner, i) => {
      pushSegment(corner, corners[(i + 1) % corners.length]);
    });
  }
  // Centre view direction.
  pushSegment(position, target);

  return {
    ...state,
    forward,
    right,
    up,
    nearDistance,
    nearCorners,
    farCorners,
    positions,
  };
};
