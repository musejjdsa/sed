// Perspective floor grid + spotlight (v1.19.0): disc centre/
// radius from selection bounds, feather alpha, segment clipping,
// per-pane grid + spotlight persistence defaults, menu toggle.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  featherAlpha, floorGridSegments, floorGridSpec, floorGridStep,
  spotlightGridForBounds,
} from '../src/view/floor-grid.js';
import { DEFAULT_LAYOUT, normalizeLayout } from '../src/view/layout.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { Store } from '../src/app/store.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('spotlight: centre under bounds, radius = footprint diagonal', () => {
  // 2x2 footprint cube at x in [-2.75,-0.75], z in [-1,1].
  const spec = spotlightGridForBounds(
    { min: [-2.75, 0, -1], max: [-0.75, 2, 1] }, 1,
  );
  assert.deepEqual(spec.center, [-1.75, 0]);
  assert.ok(close(spec.radius, Math.hypot(2, 2))); // diameter ~2x diagonal
  assert.equal(spec.spotlight, true);
  // Height doesn't widen the floor disc.
  const tall = spotlightGridForBounds(
    { min: [-1, 0, -1], max: [1, 50, 1] }, 1,
  );
  assert.ok(close(tall.radius, Math.hypot(2, 2)));
  // Point selection still gets a usable disc; no bounds, no disc.
  const point = spotlightGridForBounds(
    { min: [3, 1, 4], max: [3, 1, 4] }, 1,
  );
  assert.deepEqual(point.center, [3, 4]);
  assert.equal(point.radius, 2);
  assert.equal(spotlightGridForBounds(null, 1), null);
  assert.equal(spotlightGridForBounds(
    { min: [0, 0, Number.NaN], max: [1, 1, 1] }, 1,
  ), null);
});

test('floor spec: spotlight needs a selection, full grid follows orbit', () => {
  assert.equal(floorGridSpec({ cell: 1, spotlight: true, bounds: null }), null);
  const spot = floorGridSpec({
    cell: 1,
    spotlight: true,
    bounds: { min: [0, 0, 0], max: [2, 2, 2] },
    orbitTarget: [99, 0, 99],
    orbitRadius: 12,
  });
  assert.deepEqual(spot.center, [1, 1]); // selection, not orbit target

  const full = floorGridSpec({
    cell: 1, orbitTarget: [0.4, 1, -0.6], orbitRadius: 12,
  });
  assert.equal(full.spotlight, false);
  assert.ok(full.radius >= 26 && full.radius <= 28); // ~2.2x orbit radius
  // Centre snapped to the drawn step: small pans reuse geometry.
  const panned = floorGridSpec({
    cell: 1, orbitTarget: [0.49, 1, -0.51], orbitRadius: 12,
  });
  assert.deepEqual(panned.center, full.center);
  assert.equal(floorGridSpec({ cell: 0 }), null);
});

test('feather: full inside 65%, smooth to zero at the rim', () => {
  assert.equal(featherAlpha(0, 10), 1);
  assert.equal(featherAlpha(6.5, 10), 1);
  assert.equal(featherAlpha(10, 10), 0);
  assert.equal(featherAlpha(11, 10), 0);
  const mid = featherAlpha(8.25, 10);
  assert.ok(mid > 0.4 && mid < 0.6, `mid feather ${mid}`);
  // Monotonic through the band.
  let previous = 1;
  for (let d = 6.5; d <= 10; d += 0.25) {
    const alpha = featherAlpha(d, 10);
    assert.ok(alpha <= previous + 1e-12);
    previous = alpha;
  }
  assert.equal(featherAlpha(1, 0), 0);
});

test('segments: clipped to disc, on cell multiples, axes highlighted', () => {
  const spec = { center: [0, 0], radius: 3, spotlight: true };
  const segments = floorGridSegments(spec, 1);
  assert.ok(segments.length > 20);
  for (const segment of segments) {
    for (const point of [segment.from, segment.to]) {
      assert.equal(point[1], 0); // floor plane y = 0
      assert.ok(Math.hypot(point[0], point[2]) <= 3 + 1e-9);
    }
    // One coordinate is a whole cell multiple (the line itself).
    const onMultiple = [segment.from[0], segment.from[2]]
      .some((value) => close(value, Math.round(value)));
    assert.ok(onMultiple);
    assert.ok(segment.alpha.every((a) => a >= 0 && a <= 1));
  }
  const kinds = new Set(segments.map((s) => s.kind));
  assert.ok(kinds.has('axis-x') && kinds.has('axis-z'));
  assert.ok(kinds.has('minor'));
  // Axis segments lie on the world axes.
  for (const segment of segments.filter((s) => s.kind === 'axis-x')) {
    assert.equal(segment.from[2], 0);
  }
  for (const segment of segments.filter((s) => s.kind === 'axis-z')) {
    assert.equal(segment.from[0], 0);
  }
  // Rim endpoints feather to ~zero; centre is full strength.
  const rim = segments.filter((s) => Math.hypot(s.from[0], s.from[2]) > 2.99);
  assert.ok(rim.length && rim.every((s) => s.alpha[0] < 0.01));
  // Disc far from the origin: no world axes inside it.
  const remote = floorGridSegments(
    { center: [50, 50], radius: 3, spotlight: true }, 1,
  );
  assert.ok(remote.length);
  assert.ok(!remote.some((s) => s.kind.startsWith('axis')));
  assert.deepEqual(floorGridSegments(null, 1), []);
});

test('step doubles when zoomed out so line count stays sane', () => {
  assert.equal(floorGridStep(1, 10), 1);
  assert.equal(floorGridStep(1, 100), 2); // 200/2 = 100 lines
  assert.equal(floorGridStep(0.05, 26), 0.4);
  const segments = floorGridSegments(
    { center: [0, 0], radius: 26, spotlight: false }, 0.05,
  );
  assert.ok(segments.length < 60000, `segments ${segments.length}`);
});

test('layout: pane grids default on, spotlight off; old saves normalize', () => {
  assert.deepEqual([...DEFAULT_LAYOUT.gridVisible], [true, true, true, true]);
  assert.equal(DEFAULT_LAYOUT.spotlightGrid, false);
  const legacy = normalizeLayout({ views: ['front'] }, VIEWS);
  assert.deepEqual(legacy.gridVisible, [true, true, true, true]);
  assert.equal(legacy.spotlightGrid, false);
  const restored = normalizeLayout({
    gridVisible: [false, true, 'yes', false],
    spotlightGrid: true,
  }, VIEWS);
  assert.deepEqual(restored.gridVisible, [false, true, true, false]);
  assert.equal(restored.spotlightGrid, true);
  const junk = normalizeLayout({ gridVisible: 'no', spotlightGrid: 1 }, VIEWS);
  assert.deepEqual(junk.gridVisible, [true, true, true, true]);
  assert.equal(junk.spotlightGrid, false);
});

test('menu/store: Spotlight Grid checkbox under Preferences', () => {
  const store = new Store();
  assert.equal(store.spotlightGrid, false);
  const entry = (menus) => menus.find((m) => m.id === 'preferences').items
    .find((i) => i.id === 'toggle-spotlight-grid');
  assert.equal(entry(buildMenus(menuStateFromStore(store))).checked, false);
  let gridEvents = 0;
  store.addEventListener('change', ({ detail }) => {
    if (detail.kind === 'grid') gridEvents += 1;
  });
  store.setSpotlightGrid(true);
  assert.equal(store.spotlightGrid, true);
  assert.equal(entry(buildMenus(menuStateFromStore(store))).checked, true);
  store.setSpotlightGrid(true); // no-op, no extra event
  assert.equal(gridEvents, 1);
});
