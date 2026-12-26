// Pure geometry/model for the radial pie menu (pie-menu.js):
// Alt+Q or View > Mode / Gizmo Pie Menu. Eight slices — the
// four edit modes across the top half, the four gizmo tools
// across the bottom — so a flick up picks a mode and a flick
// down picks a tool. Angles are degrees clockwise from up
// (screen space, y down); each slice spans 45°.

export const PIE_RADIUS = 118;
export const PIE_DEAD_ZONE = 30;
export const PIE_LABEL_RADIUS = 82;

export const PIE_SLICES = [
  // Select first so an exact left flick wins its boundary.
  { id: 'gizmo-select', kind: 'gizmo', value: null, label: 'Select', shortcut: 'Q', angle: -112.5 },
  { id: 'mode-object', kind: 'mode', value: 'object', label: 'Object', shortcut: 'O', angle: -67.5 },
  { id: 'mode-vertex', kind: 'mode', value: 'vertex', label: 'Vertex', shortcut: 'V', angle: -22.5 },
  { id: 'mode-edge', kind: 'mode', value: 'edge', label: 'Edge', shortcut: 'E', angle: 22.5 },
  { id: 'mode-face', kind: 'mode', value: 'face', label: 'Face', shortcut: 'A', angle: 67.5 },
  { id: 'gizmo-scale', kind: 'gizmo', value: 'scale', label: 'Scale', shortcut: 'T', angle: 112.5 },
  { id: 'gizmo-rotate', kind: 'gizmo', value: 'rotate', label: 'Rotate', shortcut: 'R', angle: 157.5 },
  { id: 'gizmo-move', kind: 'gizmo', value: 'move', label: 'Move', shortcut: 'W', angle: -157.5 },
];

const normalizeAngle = (deg) => ((deg + 540) % 360) - 180;

// Angle of a point relative to the pie centre, degrees
// clockwise from up. Null inside the dead zone (centre), so
// opening the pie never pre-selects a slice.
export const pieAngleAt = (dx, dy, deadZone = PIE_DEAD_ZONE) => {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.hypot(dx, dy) < deadZone) return null;
  return normalizeAngle(Math.atan2(dx, -dy) * 180 / Math.PI);
};

export const pieSliceAt = (dx, dy, deadZone = PIE_DEAD_ZONE) => {
  const angle = pieAngleAt(dx, dy, deadZone);
  if (angle === null) return null;
  return PIE_SLICES.find(
    (slice) => Math.abs(normalizeAngle(angle - slice.angle)) <= 22.5,
  ) ?? null;
};

// Point at `angle` (clockwise from up) and `radius` from centre.
export const piePoint = (angle, radius) => {
  const rad = angle * Math.PI / 180;
  return [Math.sin(rad) * radius, -Math.cos(rad) * radius];
};

// SVG path for one annular sector (dead-zone hole to outer rim).
export const pieSectorPath = (slice, {
  inner = PIE_DEAD_ZONE, outer = PIE_RADIUS,
} = {}) => {
  const [x1, y1] = piePoint(slice.angle - 22.5, inner);
  const [x2, y2] = piePoint(slice.angle - 22.5, outer);
  const [x3, y3] = piePoint(slice.angle + 22.5, outer);
  const [x4, y4] = piePoint(slice.angle + 22.5, inner);
  const f = (n) => Math.round(n * 100) / 100;
  return `M ${f(x1)} ${f(y1)} L ${f(x2)} ${f(y2)} `
    + `A ${outer} ${outer} 0 0 1 ${f(x3)} ${f(y3)} `
    + `L ${f(x4)} ${f(y4)} A ${inner} ${inner} 0 0 0 ${f(x1)} ${f(y1)} Z`;
};

// Keep the whole pie on screen: clamp the centre so the rim
// stays inside the viewport (8px margin), unless the viewport
// is smaller than the pie, when it centres.
export const clampPieCenter = (x, y, width, height, radius = PIE_RADIUS) => {
  const clampAxis = (value, size) => (size <= radius * 2 + 16
    ? size / 2
    : Math.min(Math.max(value, radius + 8), size - radius - 8));
  return [clampAxis(x, width), clampAxis(y, height)];
};

export const isCurrentSlice = (slice, mode, gizmoMode) => (
  slice.kind === 'mode' ? slice.value === mode : slice.value === gizmoMode
);
