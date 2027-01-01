// Duplicate placement: a copy normally lands at the usual small
// offset from its source, but when that would put the copy's
// bounding-box centre outside the active pane, the copy is shifted
// to the centre of that view instead — a duplicate should never
// land out of sight. The shift happens in the view plane only:
// ortho depth (the axis facing the viewer) and perspective depth
// along the camera forward are preserved, so a Top-view duplicate
// keeps its height and a Perspective duplicate keeps its distance.
// Pure: the caller supplies the active pane description (see
// modeler-app's activePaneInfo) and the selection's world bounds.

export const DEFAULT_DUPLICATE_OFFSET = [1, 0, 1];

const finiteVector = (value) => (
  Array.isArray(value) && value.length === 3
  && value.every(Number.isFinite)
);

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, factor) => a.map((value) => value * factor);

const normalized = (value) => {
  if (!finiteVector(value)) return null;
  const length = Math.hypot(...value);
  return length > 0 ? scale(value, 1 / length) : null;
};

export const boundsCenter = (bounds) => {
  if (!finiteVector(bounds?.min) || !finiteVector(bounds?.max)) return null;
  return bounds.min.map((value, axis) => (value + bounds.max[axis]) / 2);
};

// Union of world bounds (multi-selection / group duplicate: one
// shared offset keeps the copies' relative layout intact).
export const unionBounds = (boundsList) => {
  const valid = (boundsList ?? []).filter(
    (bounds) => finiteVector(bounds?.min) && finiteVector(bounds?.max),
  );
  if (!valid.length) return null;
  return {
    min: [0, 1, 2].map((axis) => Math.min(
      ...valid.map((bounds) => bounds.min[axis]),
    )),
    max: [0, 1, 2].map((axis) => Math.max(
      ...valid.map((bounds) => bounds.max[axis]),
    )),
  };
};

const EPSILON = 1e-9;

// Is a world point inside the active pane's visible rect/frustum?
// Returns null when the pane description is unusable.
export const pointInView = (point, info) => {
  if (!finiteVector(point) || !finiteVector(info?.center)) return null;
  if (info.view === 'perspective') {
    const camera = info.cameraPosition;
    const right = normalized(info.cameraRight);
    const up = normalized(info.cameraUp);
    const forward = normalized(info.cameraForward);
    if (!finiteVector(camera) || !right || !up || !forward) return null;
    const relative = sub(point, camera);
    const depth = dot(relative, forward);
    if (depth <= EPSILON) return false;
    const tanHalfFov = Math.tan(
      ((info.fovDeg ?? 45) / 2) * (Math.PI / 180),
    );
    const aspect = Number.isFinite(info.aspect) && info.aspect > 0
      ? info.aspect : 1;
    return Math.abs(dot(relative, right))
        <= depth * tanHalfFov * aspect + EPSILON
      && Math.abs(dot(relative, up)) <= depth * tanHalfFov + EPSILON;
  }
  const u = normalized(info.u);
  const v = normalized(info.v);
  const viewHeight = info.viewHeight;
  if (!u || !v || !Number.isFinite(viewHeight) || viewHeight <= 0) {
    return null;
  }
  const viewWidth = Number.isFinite(info.viewWidth) && info.viewWidth > 0
    ? info.viewWidth
    : viewHeight * (Number.isFinite(info.aspect) && info.aspect > 0
      ? info.aspect : 1);
  const relative = sub(point, info.center);
  return Math.abs(dot(relative, u)) <= viewWidth / 2 + EPSILON
    && Math.abs(dot(relative, v)) <= viewHeight / 2 + EPSILON;
};

// Offset for a duplicate of `bounds` in the active pane described
// by `info`: the default small offset when the copy's centre stays
// in view, otherwise that offset plus the view-plane shift that
// centres the copy on screen. `recentered` reports which happened.
export const duplicatePlacement = (
  bounds,
  info,
  defaultOffset = DEFAULT_DUPLICATE_OFFSET,
) => {
  const offset = finiteVector(defaultOffset)
    ? [...defaultOffset] : [...DEFAULT_DUPLICATE_OFFSET];
  const center = boundsCenter(bounds);
  if (!center || !info) return { offset, recentered: false };
  const candidate = add(center, offset);
  const inside = pointInView(candidate, info);
  if (inside === null || inside) return { offset, recentered: false };

  let shift = null;
  if (info.view === 'perspective') {
    const right = normalized(info.cameraRight);
    const up = normalized(info.cameraUp);
    const forward = normalized(info.cameraForward);
    const relative = finiteVector(info.cameraPosition)
      ? sub(candidate, info.cameraPosition) : null;
    if (right && up && forward && relative
      && dot(relative, forward) > EPSILON) {
      // Centre on the view axis at the same depth.
      shift = add(
        scale(right, -dot(relative, right)),
        scale(up, -dot(relative, up)),
      );
    } else if (finiteVector(info.center)) {
      // Behind the camera: land on the orbit target itself.
      shift = sub(info.center, candidate);
    }
  } else {
    const u = normalized(info.u);
    const v = normalized(info.v);
    if (u && v && finiteVector(info.center)) {
      // Centre in the view plane; the facing axis (depth/height
      // in Top view) is untouched.
      const relative = sub(info.center, candidate);
      shift = add(
        scale(u, dot(relative, u)),
        scale(v, dot(relative, v)),
      );
    }
  }
  if (!shift) return { offset, recentered: false };
  return { offset: add(offset, shift), recentered: true };
};
