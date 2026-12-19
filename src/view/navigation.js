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
// The minimums match the rig's zoom clamps (ortho frustum height
// 0.5m, perspective orbit radius 1.5m), so framing a point or a
// tiny face zooms in as far as manual zoom allows instead of
// stopping at the old whole-scene minimums.
export const orthoFrameFrustumHeight = (size, uAxis, vAxis, aspect) => {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const extentU = Math.abs(size?.[uAxis] ?? 0);
  const extentV = Math.abs(size?.[vAxis] ?? 0);
  return Math.max(extentV, extentU / safeAspect, 0.4) * 1.25;
};

export const perspectiveFrameRadius = (size, aspect, fovDeg = 45) => {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const diagonal = Math.hypot(size?.[0] ?? 0, size?.[1] ?? 0, size?.[2] ?? 0);
  const vFov = fovDeg * Math.PI / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * safeAspect);
  const fitRadius = (diagonal / 2) / Math.sin(Math.min(vFov, hFov) / 2);
  return Math.max(fitRadius * 1.05, 1.5);
};
