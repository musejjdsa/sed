// Transform gizmo math + handle layout (pure, tested).
//
// The gizmo is the traditional Move / Rotate / Scale manipulator:
// world-axis handles (X red, Y green, Z blue) at the selection
// centroid, drawn screen-constant size and on top of the model.
// This module owns the unit-space handle geometry and the drag
// math (ray/axis projection, rotation angle from a drag plane,
// scale factor from drag distance, snapping); three-view.js draws
// and picks the handles, controller.js drives the drag, and the
// store applies the transform to the selection.

export const GIZMO_MODES = ['move', 'rotate', 'scale'];

export const GIZMO_AXES = [
  { axis: 0, name: 'X', color: '#f04444' },
  { axis: 1, name: 'Y', color: '#3ecf5a' },
  { axis: 2, name: 'Z', color: '#3b82f6' },
];

export const axisVector = (axis) => {
  const v = [0, 0, 0];
  v[axis] = 1;
  return v;
};

const add = (a, b) => a.map((c, i) => c + b[i]);
const sub = (a, b) => a.map((c, i) => c - b[i]);
const scaleVec = (a, s) => a.map((c) => c * s);
const dot = (a, b) => a.reduce((sum, c, i) => sum + c * b[i], 0);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const length = (a) => Math.hypot(...a);

// Unit-space handle layout for one gizmo mode. Points are offsets
// from the centroid in units of the gizmo's world size (the tip of
// an axis handle sits at 1). Handle kinds:
//   axis   translate/scale along one world axis (arrow / cube tip)
//   plane  translate/scale in the plane of two axes (small square)
//   center free move in the view plane / uniform scale
//   ring   rotate about one world axis (circle in its plane)
export const gizmoHandles = (mode) => {
  if (!GIZMO_MODES.includes(mode)) return [];
  const handles = [];
  if (mode === 'rotate') {
    for (const { axis, name, color } of GIZMO_AXES) {
      const [u, v] = [0, 1, 2].filter((a) => a !== axis);
      const points = [];
      const segments = 64;
      for (let i = 0; i <= segments; i += 1) {
        const angle = (i / segments) * Math.PI * 2;
        const point = [0, 0, 0];
        point[u] = Math.cos(angle) * 0.88;
        point[v] = Math.sin(angle) * 0.88;
        points.push(point);
      }
      handles.push({
        id: `ring-${axis}`, kind: 'ring', axis, name, color, points,
      });
    }
    return handles;
  }
  for (const { axis, name, color } of GIZMO_AXES) {
    const dir = axisVector(axis);
    handles.push({
      id: `axis-${axis}`,
      kind: 'axis',
      axis,
      name,
      color,
      points: [scaleVec(dir, 0.14), scaleVec(dir, 0.84)],
      tip: scaleVec(dir, 0.96),
    });
  }
  // Plane handles: square in the quadrant between two axes.
  for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) {
    const corner = (sa, sb) => {
      const point = [0, 0, 0];
      point[a] = sa;
      point[b] = sb;
      return point;
    };
    handles.push({
      id: `plane-${a}${b}`,
      kind: 'plane',
      axes: [a, b],
      axis: [0, 1, 2].find((x) => x !== a && x !== b),
      name: `${GIZMO_AXES[a].name}${GIZMO_AXES[b].name}`,
      color: '#e8eefc',
      points: [
        corner(0.18, 0.18), corner(0.38, 0.18),
        corner(0.38, 0.38), corner(0.18, 0.38),
      ],
    });
  }
  handles.push({
    id: 'center',
    kind: 'center',
    name: mode === 'scale' ? 'Uniform' : 'Free',
    color: '#e8eefc',
    points: [[0, 0, 0]],
  });
  return handles;
};

// Parameter along the axis line (axisPoint + t·axisDir) of the
// point closest to the picking ray, or null when ray and axis are
// (near-)parallel — an ortho view looking straight down the axis,
// where dragging along it has no screen direction anyway. Inputs
// must be plain [x, y, z] arrays: a Three.js Vector3 here once
// produced NaN (its components aren't indexed), which silently
// killed every face-arrow drag, so non-finite input now refuses
// loudly as null instead of propagating NaN into the drag.
const isVec3 = (v) => Array.isArray(v) && v.length === 3
  && v.every((c) => Number.isFinite(c));

export const rayAxisParam = (rayOrigin, rayDir, axisPoint, axisDir) => {
  if (![rayOrigin, rayDir, axisPoint, axisDir].every(isVec3)) return null;
  const da = dot(rayDir, axisDir);
  const denom = 1 - da * da;
  if (Math.abs(denom) < 1e-9) return null;
  const rel = sub(rayOrigin, axisPoint);
  const param = (dot(rel, axisDir) - da * dot(rel, rayDir)) / denom;
  return Number.isFinite(param) ? param : null;
};

// Ray ∩ plane (planePoint, planeNormal), or null when parallel.
export const rayPlanePoint = (rayOrigin, rayDir, planePoint, planeNormal) => {
  const denom = dot(rayDir, planeNormal);
  if (Math.abs(denom) < 1e-12) return null;
  const t = dot(sub(planePoint, rayOrigin), planeNormal) / denom;
  return add(rayOrigin, scaleVec(rayDir, t));
};

// Signed rotation (degrees, right-hand rule about +axis) from the
// drag start point to the current point, measured in the plane
// perpendicular to the axis through the centroid. Points are
// projected into that plane first, so a drag ray that meets the
// plane off-axis still reads correctly. Null when either point
// sits on the axis (angle undefined).
export const rotationAngleDelta = (centroid, axis, startPoint, currentPoint) => {
  const dir = axisVector(axis);
  const radial = (point) => {
    const rel = sub(point, centroid);
    return sub(rel, scaleVec(dir, dot(rel, dir)));
  };
  const a = radial(startPoint);
  const b = radial(currentPoint);
  if (length(a) < 1e-9 || length(b) < 1e-9) return null;
  const sin = dot(dir, cross(a, b));
  const cos = dot(a, b);
  return Math.atan2(sin, cos) * 180 / Math.PI;
};

// Scale factor from drag distance ratio, clamped so a drag through
// the centroid can't collapse or invert the selection.
export const scaleFactorFromDistances = (startDistance, currentDistance) => {
  if (!Number.isFinite(startDistance) || startDistance <= 1e-9) return null;
  if (!Number.isFinite(currentDistance)) return null;
  return Math.max(0.05, currentDistance / startDistance);
};

// Snap a drag amount to an increment (grid cell metres, 15°,
// 0.1 factor). A non-positive increment disables snapping.
export const snapValue = (value, increment) => (
  increment > 0 ? Math.round(value / increment) * increment : value
);

// Face-arrow snap increment: a tenth of the grid cell. Snapping
// the drag distance to whole cells made adjustment drags under
// half a cell register as exactly zero (the arrow felt dead in
// every pane); tenth-cell steps stay grid-aligned while remaining
// responsive at the default 1m cell.
export const faceArrowSnapIncrement = (cell) => (
  cell > 0 ? cell / 10 : 0
);

// Shift during the drag = fine (hundredth-cell), the same
// Shift-means-fine rule as Rotate/Scale where alignment has no
// meaning. Shift at press time still bypasses the arrow so
// shift-click selection works through it.
export const snapFaceArrowDistance = (distance, cell, snap, shiftKey = false) => {
  if (shiftKey) return snapValue(distance, faceArrowSnapIncrement(cell) / 10);
  return snap ? snapValue(distance, faceArrowSnapIncrement(cell)) : distance;
};

// --- screen-space picking -----------------------------------------------------

export const pointSegmentDistance2D = (px, py, a, b) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq
    ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / lenSq))
    : 0;
  return Math.hypot(px - (a.x + dx * t), py - (a.y + dy * t));
};

// Face-normal arrow under a pane pixel: within 14px of the shaft
// or hub, or 18px of the tip. A normal pointing at the camera
// projects to a dot — the tip/hub circles still pick it, and the
// drag falls back to vertical screen travel (below).
export const pickFaceArrow = (screenCentre, screenBase, screenTip, px, py) => {
  if (![screenCentre, screenBase, screenTip].every((p) => p
    && Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
  const shaftDistance = pointSegmentDistance2D(px, py, screenBase, screenTip);
  const tipDistance = Math.hypot(px - screenTip.x, py - screenTip.y);
  const hubDistance = Math.hypot(px - screenCentre.x, py - screenCentre.y);
  return shaftDistance <= 14 || tipDistance <= 18 || hubDistance <= 14;
};

// Face-arrow drag distance in metres. Normally the ray/axis
// parameter delta; when the normal points at the camera the axis
// has no screen direction, so vertical travel drives it instead
// (drag up = along the normal, down = against it), scaled by the
// pane's metres-per-pixel at the arrow. Null when neither works.
export const faceArrowDragDistance = ({
  startParam, param, startY, currentY, metresPerPixel,
}) => {
  if (Number.isFinite(startParam) && Number.isFinite(param)) {
    return param - startParam;
  }
  if (startParam === null && Number.isFinite(startY)
    && Number.isFinite(currentY) && metresPerPixel > 0) {
    return (startY - currentY) * metresPerPixel;
  }
  return null;
};

export const pointInPolygon2D = (px, py, points) => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    if ((a.y > py) !== (b.y > py)
      && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
};

// Pick a gizmo handle from projected screen points. `projected` is
// [{ handle, points: [{x, y}], tip?: {x, y} }]. Centre and plane
// handles get a small priority bonus so they win over an axis line
// passing underneath; everything must land within ~12px.
export const pickGizmoHandle = (projected, px, py, thresholdPx = 12) => {
  let best = null;
  for (const { handle, points, tip } of projected) {
    let distance;
    if (handle.kind === 'center') {
      distance = Math.hypot(px - points[0].x, py - points[0].y) - 4;
    } else if (handle.kind === 'plane') {
      distance = pointInPolygon2D(px, py, points)
        ? 0
        : Math.min(...points.map((point, i) => pointSegmentDistance2D(
          px, py, point, points[(i + 1) % points.length],
        ))) - 2;
    } else {
      const line = tip ? [...points, tip] : points;
      distance = Math.min(...line.slice(1).map((point, i) => (
        pointSegmentDistance2D(px, py, line[i], point)
      )));
    }
    if (distance <= thresholdPx && (!best || distance < best.distance)) {
      best = { handle, distance };
    }
  }
  return best?.handle ?? null;
};

// --- gizmo viewport visibility -----------------------------------------------
// The gizmo must be visible in a pane whenever the selected
// object itself is visible there, and only then. Drawing is
// depth-test-off at the top render order, so occlusion by other
// geometry was never the problem; the gizmo used to vanish when
// (a) any single handle point fell behind the Perspective
// camera, (b) the selection centroid sat off-screen while part
// of the object was still in view, or (c) it kept drawing for
// Ghost/Off/isolated-out selections whose object wasn't drawn
// at all. This pure decision fixes the geometry half: given the
// centroid's screen point and the selection's projected points
// ({x, y, behind}), it says whether to draw and where the drawn
// centre goes — the true centroid when that is comfortably
// on-screen, else clamped into the pane (margin keeps the
// centre handle + axis roots reachable) so a partially visible
// object always has a grabbable gizmo. The caller additionally
// requires the selection to be display-visible (On, not
// isolated out) in that pane.
export const GIZMO_VIEWPORT_MARGIN_PX = 56;

export const gizmoViewportVisibility = ({
  centroidScreen = null,
  selectionScreenPoints = [],
  width = 0,
  height = 0,
  marginPx = GIZMO_VIEWPORT_MARGIN_PX,
} = {}) => {
  const hidden = { visible: false, centre: null, clamped: false };
  if (!(width > 0) || !(height > 0)) return hidden;
  const inView = (p) => p && !p.behind
    && Number.isFinite(p.x) && Number.isFinite(p.y)
    && p.x >= 0 && p.x <= width && p.y >= 0 && p.y <= height;
  const visiblePoints = (selectionScreenPoints ?? []).filter(inView);
  const centroidInView = inView(centroidScreen);
  if (!visiblePoints.length && !centroidInView) return hidden;
  // Anchor: the true centroid when usable, else the centre of
  // the visible part of the selection (centroid behind the
  // camera projects to nonsense, so never clamp that).
  const anchor = centroidScreen && !centroidScreen.behind
    && Number.isFinite(centroidScreen.x)
    && Number.isFinite(centroidScreen.y)
    ? centroidScreen
    : {
      x: visiblePoints.reduce((sum, p) => sum + p.x, 0)
        / visiblePoints.length,
      y: visiblePoints.reduce((sum, p) => sum + p.y, 0)
        / visiblePoints.length,
    };
  const marginX = Math.min(marginPx, width / 2);
  const marginY = Math.min(marginPx, height / 2);
  const centre = {
    x: Math.max(marginX, Math.min(width - marginX, anchor.x)),
    y: Math.max(marginY, Math.min(height - marginY, anchor.y)),
  };
  return {
    visible: true,
    centre,
    clamped: centre.x !== anchor.x || centre.y !== anchor.y
      || anchor !== centroidScreen,
  };
};

// Fit the whole gizmo inside the pane. The centre clamp above
// only guarantees the centre handle is reachable: the axis tips
// sit ~88px out (plus cone), so a selection zoomed in near a
// pane edge — or a short stacked pane — left the green Y arrow
// (and friends) spilling off-screen even though the selection
// itself was visible. Given the drawn centre and every handle
// point's screen offset from it (px, at the current gizmo
// size), this returns the centre shifted the minimum amount
// that brings all handle points inside the pane with padding,
// and a scale (≤1) shrinking the gizmo when its extent cannot
// fit the pane at full size. Zoom-independent: offsets are
// screen px, so ortho and perspective behave identically, and
// drag math (true centroid) is untouched — only the drawn
// centre/size move, exactly like the clamp above.
export const GIZMO_FIT_PADDING_PX = 16;

export const fitGizmoToViewport = ({
  centre = null,
  offsets = [],
  width = 0,
  height = 0,
  paddingPx = GIZMO_FIT_PADDING_PX,
} = {}) => {
  if (!centre || !Number.isFinite(centre.x)
    || !Number.isFinite(centre.y)
    || !(width > 0) || !(height > 0)) {
    return { centre, scale: 1, shifted: false };
  }
  const points = (offsets ?? []).filter((p) => p
    && Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!points.length) return { centre, scale: 1, shifted: false };
  const pad = Math.max(0, Math.min(paddingPx, width / 2, height / 2));
  const minX = Math.min(...points.map((p) => p.x));
  const maxX = Math.max(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y));
  const maxY = Math.max(...points.map((p) => p.y));
  // Shrink only when the extent itself cannot fit; a gizmo
  // that fits keeps its full screen-constant size.
  let scale = 1;
  if (maxX - minX > width - 2 * pad) {
    scale = Math.min(scale, (width - 2 * pad) / (maxX - minX));
  }
  if (maxY - minY > height - 2 * pad) {
    scale = Math.min(scale, (height - 2 * pad) / (maxY - minY));
  }
  // Minimum shift bringing every (scaled) point inside.
  const shiftAxis = (value, min, max, extent) => {
    const low = pad - min * scale;
    const high = extent - pad - max * scale;
    return Math.max(low, Math.min(high, value));
  };
  const fitted = {
    x: shiftAxis(centre.x, minX, maxX, width),
    y: shiftAxis(centre.y, minY, maxY, height),
  };
  return {
    centre: fitted,
    scale,
    shifted: fitted.x !== centre.x || fitted.y !== centre.y,
  };
};
