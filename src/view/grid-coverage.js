// Pure grid-rebuild decision logic (no Three.js import, so it is
// unit-testable in Node). Panning used to rebuild the whole grid
// geometry on every pointermove; instead the grid is built covering
// GRID_EXTENT_SCALE times the frustum and only rebuilt when the
// view moves/zooms out of that covered rect (or the view/cell
// changes). Lines stay on exact cell multiples either way — the
// built grid is world-space, panning just moves the camera over it.

export const GRID_EXTENT_SCALE = 2;

// Snapshot of everything the drawn grid depends on, in view-plane
// (u, v) coordinates. `center` may be a THREE.Vector3 or [x, y, z].
export const gridViewState = ({ view, def, center, frustumHeight, aspect, cell }) => {
  const c = Array.isArray(center) ? center : [center.x, center.y, center.z];
  const dot = (axis) => c[0] * axis[0] + c[1] * axis[1] + c[2] * axis[2];
  const halfH = frustumHeight / 2;
  return {
    view,
    cell,
    frustumHeight,
    aspect,
    centerU: dot(def.u),
    centerV: dot(def.v),
    halfW: halfH * aspect,
    halfH,
  };
};

// Does the grid built for `prev` (covering extentScale x its
// frustum around its center) still serve the view described by
// `next`? Rebuild when the view or cell changed, when the visible
// rect pokes outside the covered rect, or when zooming in far
// enough that the drawn step (chosen for prev's frustum) would be
// too coarse. Zooming out is covered by the rect check.
export const needsGridRebuild = (prev, next, extentScale = GRID_EXTENT_SCALE) => {
  if (!prev || !next) return true;
  if (prev.view !== next.view || prev.cell !== next.cell) return true;
  if (!(next.cell > 0)) return prev.cell > 0;
  if (next.frustumHeight < prev.frustumHeight / extentScale) return true;
  const covered = (center, half, nextCenter, nextHalf) => (
    nextCenter - nextHalf >= center - half * extentScale
    && nextCenter + nextHalf <= center + half * extentScale
  );
  return !covered(prev.centerU, prev.halfW, next.centerU, next.halfW)
    || !covered(prev.centerV, prev.halfH, next.centerV, next.halfH);
};
