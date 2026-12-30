// All Preferences modal (v1.22.0): category model, spotlight
// presentation settings (size/feather/opacity/colour) normalize
// + persist, spotlight radius/feather math, menu entry.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PREFERENCE_CATEGORIES, normalizePreferenceCategory,
} from '../src/components/preferences-model.js';
import {
  DEFAULT_GRID_SETTINGS, normalizeGridSettings,
} from '../src/view/grid-settings.js';
import {
  featherAlpha, floorGridSegments, floorGridSpec,
  spotlightGridForBounds,
} from '../src/view/floor-grid.js';
import { normalizeLayout } from '../src/view/layout.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { Store } from '../src/app/store.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

test('categories: General + Appearance + Grid + Diagnostics + Walkthrough, unknown lands on Grid', () => {
  assert.deepEqual(
    PREFERENCE_CATEGORIES.map((c) => c.id),
    ['general', 'appearance', 'grid', 'diagnostics', 'walkthrough'],
  );
  assert.equal(normalizePreferenceCategory('general'), 'general');
  assert.equal(normalizePreferenceCategory('appearance'), 'appearance');
  assert.equal(normalizePreferenceCategory('grid'), 'grid');
  assert.equal(normalizePreferenceCategory('nope'), 'grid');
  assert.equal(normalizePreferenceCategory(null), 'grid');
});

test('menu: All Preferences… under Preferences with Ctrl+,', () => {
  const store = new Store();
  const items = buildMenus(menuStateFromStore(store))
    .find((m) => m.id === 'preferences').items;
  const entry = items.find((i) => i.id === 'all-preferences');
  assert.equal(entry.label, 'All Preferences…');
  assert.equal(entry.shortcut, 'Ctrl+,');
  assert.ok(!entry.disabled);
});

test('spotlight settings: defaults, clamp, junk fallback', () => {
  const d = DEFAULT_GRID_SETTINGS;
  assert.equal(d.spotlightSize, 1);
  assert.equal(d.spotlightFeather, 0.65);
  assert.equal(d.spotlightOpacity, 1);
  assert.equal(d.spotlightColorOverride, false);
  const out = normalizeGridSettings({
    spotlightSize: 99,
    spotlightFeather: -1,
    spotlightOpacity: 7,
    spotlightColorOverride: 'yes',
    spotlightColor: '#AABBCC',
  });
  assert.equal(out.spotlightSize, 3); // clamped 0.5..3
  assert.equal(out.spotlightFeather, 0);
  assert.equal(out.spotlightOpacity, 1);
  assert.equal(out.spotlightColorOverride, false);
  assert.equal(out.spotlightColor, '#aabbcc');
  assert.equal(normalizeGridSettings({ spotlightSize: 0.1 }).spotlightSize, 0.5);
  assert.equal(
    normalizeGridSettings({ spotlightFeather: 2 }).spotlightFeather,
    0.95,
  );
  assert.equal(
    normalizeGridSettings({ spotlightSize: Number.NaN }).spotlightSize,
    1,
  );
  assert.equal(
    normalizeGridSettings({ spotlightColor: 'red' }).spotlightColor,
    d.spotlightColor,
  );
});

test('spotlight settings persist through store + layout, reset restores', () => {
  const store = new Store();
  store.setGridSettings({
    spotlightSize: 1.5,
    spotlightFeather: 0.3,
    spotlightOpacity: 0.6,
    spotlightColorOverride: true,
    spotlightColor: '#112233',
  });
  const restored = normalizeLayout(
    { gridSettings: store.gridSettings }, VIEWS,
  );
  assert.deepEqual(restored.gridSettings, store.gridSettings);
  // Legacy layout (pre-spotlight-settings) gets the defaults.
  const legacy = normalizeLayout(
    { gridSettings: { majorEvery: 3 } }, VIEWS,
  );
  assert.equal(legacy.gridSettings.spotlightSize, 1);
  assert.equal(legacy.gridSettings.spotlightFeather, 0.65);
  store.resetGridSettings();
  assert.deepEqual(store.gridSettings, normalizeGridSettings(null));
});

test('spotlight radius scales with size multiplier', () => {
  const bounds = { min: [-1, 0, -1], max: [1, 2, 1] };
  const base = spotlightGridForBounds(bounds, 1);
  assert.ok(close(base.radius, Math.hypot(2, 2)));
  assert.ok(close(
    spotlightGridForBounds(bounds, 1, 2).radius,
    base.radius * 2,
  ));
  assert.ok(close(
    spotlightGridForBounds(bounds, 1, 0.5).radius,
    base.radius * 0.5,
  ));
  // Out-of-range multipliers clamp like the settings do.
  assert.ok(close(
    spotlightGridForBounds(bounds, 1, 99).radius,
    base.radius * 3,
  ));
  // Point selection minimum disc scales too.
  const point = { min: [3, 1, 4], max: [3, 1, 4] };
  assert.equal(spotlightGridForBounds(point, 1, 1.5).radius, 3);
  // floorGridSpec threads the preference through.
  const spec = floorGridSpec({
    cell: 1, spotlight: true, bounds, spotlightSize: 2,
  });
  assert.ok(close(spec.radius, base.radius * 2));
});

test('feather: fade-start preference moves the band', () => {
  assert.equal(featherAlpha(5, 10), 1); // default start 65%
  assert.equal(featherAlpha(5, 10, 0.65), 1);
  assert.ok(featherAlpha(5, 10, 0) < 0.6); // feather from centre
  assert.equal(featherAlpha(9, 10, 0.95), 1); // hard-edged disc
  assert.equal(featherAlpha(10, 10, 0.95), 0); // still zero at rim
  assert.equal(featherAlpha(5, 10, Number.NaN), 1); // junk = default
  // Monotonic for a custom start too.
  let previous = 1;
  for (let d = 0; d <= 10; d += 0.5) {
    const alpha = featherAlpha(d, 10, 0.2);
    assert.ok(alpha <= previous + 1e-12);
    previous = alpha;
  }
});

test('segments: spotlight opacity + feather apply only in the disc', () => {
  const settings = normalizeGridSettings({
    majorOpacity: 1,
    minorOpacity: 1,
    spotlightOpacity: 0.5,
    spotlightFeather: 0.95,
  });
  const spot = floorGridSegments(
    { center: [0, 0], radius: 10, spotlight: true }, 1, settings,
  );
  // Centre alpha = opacity x spotlight opacity.
  const centre = spot.filter((s) => Math.hypot(s.from[0], s.from[2]) < 1);
  assert.ok(centre.length);
  assert.ok(centre.every((s) => s.alpha[0] <= 0.5 + 1e-9));
  // Feather from 95%: near-rim lines stay near full (x opacity).
  const nearRim = spot.filter((s) => {
    const d = Math.hypot(s.from[0], s.from[2]);
    return d > 8.5 && d < 9.4;
  });
  assert.ok(nearRim.length);
  assert.ok(nearRim.some((s) => s.alpha[0] > 0.45));
  // Full floor grid ignores spotlight presentation.
  const full = floorGridSegments(
    { center: [0, 0], radius: 10, spotlight: false }, 1, settings,
  );
  const fullCentre = full.filter(
    (s) => Math.hypot(s.from[0], s.from[2]) < 1,
  );
  assert.ok(fullCentre.some((s) => s.alpha[0] > 0.9));
});
