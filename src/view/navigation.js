// Pure pointer-navigation rules for a view pane. Keeping the
// button/modifier decision here makes the Perspective pan binding
// unit-testable without a DOM or Three.js.
//
// Orthographic panes always pan. Perspective panes orbit, except
// Shift turns the same navigation drag into a pan:
//   Shift+right-drag, Shift+middle-drag,
//   Shift+Space+left-drag, Shift+Alt+left-drag.
// Plain Shift+left-drag is deliberately NOT navigation: it remains
// selection/marquee input.

export const navigationDragType = ({
  isOrtho,
  button,
  shiftKey = false,
  altKey = false,
  spaceDown = false,
} = {}) => {
  const navigate = button === 1 || button === 2
    || (button === 0 && (spaceDown || altKey));
  if (!navigate) return null;
  if (isOrtho || shiftKey) return 'pan';
  return 'orbit';
};

// Cursor while a navigation drag is in progress. Both pan and
// orbit are grab-the-world drags; pan gets the same closed-hand
// feedback in ortho and Perspective panes.
export const navigationCursor = (type) => (
  type === 'pan' || type === 'orbit' ? 'grabbing' : null
);

// Pure camera-fit distances for a world-space bounds size. CameraRig
// owns the Three.js cameras; these formulas stay here so framing a
// small selection (one face/vertex) can be tested in Node.
//
// Zoom range (v1.83.1): ortho frustum height 0.02m (2cm, mm-scale
// detail) to 5000m (city scale); perspective orbit radius 0.05m to
// 5000m. Frame minimums match the zoom clamps.
export const ORTHO_MIN_FRUSTUM = 0.02;
export const ORTHO_MAX_FRUSTUM = 5000;
export const PERSP_MIN_RADIUS = 0.05;
export const PERSP_MAX_RADIUS = 5000;
export const clampOrthoFrustum = (h) => Math.min(ORTHO_MAX_FRUSTUM, Math.max(ORTHO_MIN_FRUSTUM, h));
export const clampPerspRadius = (r) => Math.min(PERSP_MAX_RADIUS, Math.max(PERSP_MIN_RADIUS, r));
// Smooth wheel zoom: normalize deltaMode (pixel/line/page), clamp
// per-event factor so trackpads and notched wheels both feel even.
export const wheelZoomFactor = (deltaY, deltaMode = 0) => {
  const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
  return Math.exp(-Math.max(-240, Math.min(240, px)) * 0.0015);
};
// Adaptive clipping planes so depth precision holds at both ends.
export const perspClipPlanes = (radius) => ({
  near: Math.max(0.001, radius / 1000),
  far: Math.max(400, radius * 20),
});
export const orthoFrameFrustumHeight = (size, uAxis, vAxis, aspect) => {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const extentU = Math.abs(size?.[uAxis] ?? 0);
  const extentV = Math.abs(size?.[vAxis] ?? 0);
  return clampOrthoFrustum(Math.max(extentV, extentU / safeAspect, ORTHO_MIN_FRUSTUM / 1.25) * 1.25);
};

export const perspectiveFrameRadius = (size, aspect, fovDeg = 45) => {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const diagonal = Math.hypot(size?.[0] ?? 0, size?.[1] ?? 0, size?.[2] ?? 0);
  const vFov = fovDeg * Math.PI / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * safeAspect);
  const fitRadius = (diagonal / 2) / Math.sin(Math.min(vFov, hFov) / 2);
  return clampPerspRadius(Math.max(fitRadius * 1.05, PERSP_MIN_RADIUS));
};
