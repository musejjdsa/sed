// Grid presentation settings (v1.20.0): defaults legible
// against the pane backdrop, normalization of untrusted
// persisted values, store/layout persistence round-trip, and
// floor segments honouring major-every/opacity/axis settings.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_GRID_SETTINGS, PANE_BACKGROUNDS, blendHex, contrastRatio,
  effectiveContrast, normalizeGridSettings,
} from '../src/view/grid-settings.js';
import { floorGridSegments } from '../src/view/floor-grid.js';
import { normalizeLayout } from '../src/view/layout.js';
import { Store } from '../src/app/store.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];

test('contrast helpers: blend + WCAG ratio sanity', () => {
  assert.equal(blendHex('#ffffff', 1, '#000000'), '#ffffff');
  assert.equal(blendHex('#ffffff', 0, '#000000'), '#000000');
  assert.equal(blendHex('#ffffff', 0.5, '#000000'), '#808080');
  assert.ok(Math.abs(contrastRatio('#ffffff', '#000000') - 21) < 0.01);
  assert.equal(contrastRatio('#123456', '#123456'), 1);
});

test('defaults: major/axes clearly legible on both backdrop stops', () => {
  const d = DEFAULT_GRID_SETTINGS;
  for (const bg of PANE_BACKGROUNDS) {
    // Old major (#59637a @ .85) was ~2.2:1 — the reported bug.
    assert.ok(effectiveContrast('#59637a', 0.85, bg) < 2.6);
    assert.ok(
      effectiveContrast(d.majorColor, d.majorOpacity, bg) >= 5.5,
      `major vs ${bg}`,
    );
    // Minor stays subordinate but visible.
    const minor = effectiveContrast(d.minorColor, d.minorOpacity, bg);
    assert.ok(minor >= 1.8 && minor < 3, `minor ${minor} vs ${bg}`);
    for (const axis of d.axisColors) {
      assert.ok(
        effectiveContrast(axis, d.axisOpacity, bg) >= 5,
        `axis ${axis} vs ${bg}`,
      );
    }
  }
});

test('normalize: junk falls back, valid values clamp/keep', () => {
  assert.deepEqual(normalizeGridSettings(null), {
    ...DEFAULT_GRID_SETTINGS,
    axisColors: [...DEFAULT_GRID_SETTINGS.axisColors],
  });
  const out = normalizeGridSettings({
    majorEvery: 0,
    minorColor: 'red',
    minorOpacity: 7,
    majorColor: '#AABBCC',
    majorOpacity: -1,
    showAxes: 'yes',
    axisColors: ['#112233', 'nope'],
    axisOpacity: Number.NaN,
  });
  assert.equal(out.majorEvery, 1); // clamped into 1..50
  assert.equal(out.minorColor, DEFAULT_GRID_SETTINGS.minorColor);
  assert.equal(out.minorOpacity, 1);
  assert.equal(out.majorColor, '#aabbcc');
  assert.equal(out.majorOpacity, 0);
  assert.equal(out.showAxes, true);
  assert.deepEqual(out.axisColors, [
    '#112233',
    DEFAULT_GRID_SETTINGS.axisColors[1],
    DEFAULT_GRID_SETTINGS.axisColors[2],
  ]);
  assert.equal(out.axisOpacity, DEFAULT_GRID_SETTINGS.axisOpacity);
  assert.equal(normalizeGridSettings({ majorEvery: 999 }).majorEvery, 50);
  assert.equal(normalizeGridSettings({ majorEvery: 2.5 }).majorEvery, 5);
});

test('store + layout: settings persist and reset', () => {
  const store = new Store();
  let gridEvents = 0;
  store.addEventListener('change', ({ detail }) => {
    if (detail.kind === 'grid') gridEvents += 1;
  });
  store.setGridSettings({ majorColor: '#ff0000', majorEvery: 10 });
  assert.equal(store.gridSettings.majorColor, '#ff0000');
  assert.equal(store.gridSettings.majorEvery, 10);
  store.setGridSettings({ majorColor: '#ff0000' }); // no-op
  assert.equal(gridEvents, 1);
  // Layout round-trip (what modeler-app saves to localStorage).
  const restored = normalizeLayout(
    { gridSettings: store.gridSettings }, VIEWS,
  );
  assert.deepEqual(restored.gridSettings, store.gridSettings);
  // Legacy layout without settings gets defaults.
  assert.deepEqual(
    normalizeLayout({}, VIEWS).gridSettings,
    normalizeGridSettings(null),
  );
  store.resetGridSettings();
  assert.deepEqual(store.gridSettings, normalizeGridSettings(null));
});

test('floor segments honour settings: major-every, opacity, axes off', () => {
  const spec = { center: [0, 0], radius: 6, spotlight: false };
  const every3 = floorGridSegments(spec, 1, normalizeGridSettings({
    majorEvery: 3, minorOpacity: 0.2, majorOpacity: 0.4,
  }));
  const majorXs = new Set(every3
    .filter((s) => s.kind === 'major' && s.from[0] === s.to[0])
    .map((s) => s.from[0]));
  assert.deepEqual([...majorXs].sort((a, b) => a - b), [-3, 3]);
  // Centre alpha = configured opacity (feather is 1 there).
  const centreMajor = every3.find((s) => s.kind === 'major'
    && s.from[0] === 3 && Math.abs(s.from[2]) < 1);
  assert.ok(centreMajor.alpha[0] <= 0.4 + 1e-9);
  const noAxes = floorGridSegments(spec, 1, normalizeGridSettings({
    showAxes: false,
  }));
  assert.ok(!noAxes.some((s) => s.kind.startsWith('axis')));
  // Origin lines still drawn as ordinary lines (no gap).
  assert.ok(noAxes.some((s) => s.from[0] === 0 && s.to[0] === 0));
  assert.ok(noAxes.some((s) => s.from[2] === 0 && s.to[2] === 0));
});
