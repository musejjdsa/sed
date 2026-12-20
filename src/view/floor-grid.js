// Pure Perspective floor-grid math: where the circular XZ grid
// sits, how large it is, and the line segments (with feathered
// alpha) grid.js turns into Three.js geometry. No Three/DOM here,
// so radius/centre/feather rules are unit-tested directly.
//
// The floor is always the world XZ plane at y = 0 — the ground
// objects rest on — never the selection's base height, so a
// floating selection still gets its grid on the floor beneath it.
// Lines sit on world cell multiples (matching snapping), the X/Z
// world axes are highlighted, and alpha feathers to zero at the
// circular edge so the grid melts into the backdrop instead of
// ending at a hard rim.

const finite = (value) => typeof value === 'number' && Number.isFinite(value);

// Alpha multiplier at `distance` from the grid centre: full
// strength inside `fadeStart` (a radius fraction, default 65% —
// the spotlight feather preference), smoothstep down to zero at
// the rim. fadeStart 0 feathers from the centre; values at/above
// 1 are clamped so the band never vanishes entirely.
export const featherAlpha = (distance, radius, fadeStart = 0.65) => {
  if (!(radius > 0) || !finite(distance)) return 0;
  const start = finite(fadeStart)
    ? Math.min(0.95, Math.max(0, fadeStart))
    : 0.65;
  const t = Math.abs(distance) / radius;
  if (t <= start) return 1;
  if (t >= 1) return 0;
  const s = (1 - t) / (1 - start);
  return s * s * (3 - 2 * s); // smoothstep
};

// Spotlight disc for a selection's world bounds: centred under
// the bounds on the floor, radius = the footprint (XZ) diagonal
// times `sizeMultiplier` (the spotlight size preference; 1 gives
// a diameter ~2x the selection's footprint diagonal). A
// point/line selection (single vertex, vertical face) still gets
// a usable disc of a few cells, scaled the same way. Null when
// there is no usable selection — spotlight with nothing selected
// draws no grid at all.
export const spotlightGridForBounds = (bounds, cell, sizeMultiplier = 1) => {
  if (!bounds || !(cell > 0)) return null;
  const { min, max } = bounds;
  if (![...min, ...max].every(finite)) return null;
  const size = finite(sizeMultiplier)
    ? Math.min(3, Math.max(0.5, sizeMultiplier))
    : 1;
  const sizeX = Math.max(0, max[0] - min[0]);
  const sizeZ = Math.max(0, max[2] - min[2]);
  return {
    center: [(min[0] + max[0]) / 2, (min[2] + max[2]) / 2],
    radius: Math.max(Math.hypot(sizeX, sizeZ), cell * 2) * size,
    spotlight: true,
  };
};

// The floor disc to draw in a Perspective pane. Spotlight on:
// only the selection disc (null = draw nothing). Spotlight off:
// a disc centred under the orbit target, sized to the orbit
// distance so it fills the view at any zoom, centre snapped to
// the drawn step so small pans reuse the cached geometry (lines
// are world-aligned either way; only the feather centre moves,
// by less than one step).
export const floorGridSpec = ({
  cell, spotlight = false, bounds = null, spotlightSize = 1,
  orbitTarget = [0, 0, 0], orbitRadius = 12,
}) => {
  if (!(cell > 0)) return null;
  if (spotlight) return spotlightGridForBounds(bounds, cell, spotlightSize);
  const radius = Math.min(
    Math.max((finite(orbitRadius) ? orbitRadius : 12) * 2.2, cell * 10),
    cell * 400,
  );
  const step = floorGridStep(cell, radius);
  const snap = (value) => Math.round((finite(value) ? value : 0) / step) * step;
  return {
    center: [snap(orbitTarget[0]), snap(orbitTarget[2])],
    radius: Math.ceil(radius / step) * step,
    spotlight: false,
  };
};

// Drawn line step: the cell size, doubled until at most ~160
// lines span the disc (same rule as the ortho grid), so zooming
// far out or shrinking the cell never floods the pane. Lines
// stay on cell multiples, so snapping aligns with a subset.
export const floorGridStep = (cell, radius) => {
  let step = cell;
  while ((radius * 2) / step > 160) step *= 2;
  return step;
};

// Base alpha per line kind from grid settings (grid-settings.js);
// feather multiplies on top. Inside a spotlight disc every line
// also scales by the spotlight opacity preference. Defaults keep
// the old call shape.
const baseAlpha = (settings, spotlight) => {
  const scale = spotlight ? (settings?.spotlightOpacity ?? 1) : 1;
  return {
    minor: (settings?.minorOpacity ?? 0.55) * scale,
    major: (settings?.majorOpacity ?? 0.95) * scale,
    'axis-x': (settings?.axisOpacity ?? 1) * scale,
    'axis-z': (settings?.axisOpacity ?? 1) * scale,
  };
};

// Line segments for a disc spec: [{ from: [x, 0, z], to, kind,
// alpha: [fromAlpha, toAlpha] }]. Each grid line is clipped to
// the circle and subdivided so the feather varies smoothly along
// it (vertex alpha interpolates between segment ends).
export const floorGridSegments = (spec, cell, settings = null) => {
  if (!spec || !(cell > 0) || !(spec.radius > 0)) return [];
  const [cx, cz] = spec.center;
  const { radius } = spec;
  const step = floorGridStep(cell, radius);
  const majorEvery = Math.max(1, Math.round((cell * (settings?.majorEvery ?? 5)) / step));
  // Subdivision length: fine enough for the feather band, never
  // finer than a quarter step (segment-count guard).
  const chunk = Math.min(step, Math.max(step / 4, radius / 48));
  const segments = [];

  const pushLine = (fixed, axis, kind) => {
    // `axis` 0: line x = fixed, running along z. Axis 2: z = fixed,
    // running along x. Clip the run to the circle.
    const offset = fixed - (axis === 0 ? cx : cz);
    if (Math.abs(offset) >= radius) return;
    const half = Math.sqrt(radius * radius - offset * offset);
    const centre = axis === 0 ? cz : cx;
    const start = centre - half;
    const end = centre + half;
    const pieces = Math.max(1, Math.ceil((end - start) / chunk));
    const pointAt = (along) => (axis === 0
      ? [fixed, 0, along]
      : [along, 0, fixed]);
    const alphaAt = (along) => baseAlpha(settings, spec.spotlight)[kind]
      * featherAlpha(
        Math.hypot(offset, along - centre), radius,
        spec.spotlight ? (settings?.spotlightFeather ?? 0.65) : 0.65,
      );
    for (let i = 0; i < pieces; i += 1) {
      const a = start + ((end - start) * i) / pieces;
      const b = start + ((end - start) * (i + 1)) / pieces;
      segments.push({
        from: pointAt(a),
        to: pointAt(b),
        kind,
        alpha: [alphaAt(a), alphaAt(b)],
      });
    }
  };

  const firstX = Math.ceil((cx - radius) / step);
  const lastX = Math.floor((cx + radius) / step);
  for (let i = firstX; i <= lastX; i += 1) {
    if (i === 0 && settings?.showAxes !== false) continue; // Z axis separate
    pushLine(i * step, 0, i % majorEvery === 0 ? 'major' : 'minor');
  }
  const firstZ = Math.ceil((cz - radius) / step);
  const lastZ = Math.floor((cz + radius) / step);
  for (let i = firstZ; i <= lastZ; i += 1) {
    if (i === 0 && settings?.showAxes !== false) continue; // X axis separate
    pushLine(i * step, 2, i % majorEvery === 0 ? 'major' : 'minor');
  }
  // World axes through the origin, clipped to the disc like any
  // other line (absent when the disc doesn't reach them).
  if (settings?.showAxes !== false) {
    pushLine(0, 2, 'axis-x');
    pushLine(0, 0, 'axis-z');
  }
  return segments;
};
