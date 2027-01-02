// Unit tests for the pure 4-pane layout math (src/view/layout.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LAYOUT, MIN_PANE_HEIGHT_PX, MIN_PANE_WIDTH_PX,
  clampColumnFraction, clampRowFractions, columnFractionAt, minFraction,
  normalizeLayout, resetColumnFraction, resetRowPair, resizeRows,
} from '../src/view/layout.js';
import { normalizeGridSettings } from '../src/view/grid-settings.js';
import { normalizeGhostSettings } from '../src/view/ghost-settings.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
const close = (a, b) => Math.abs(a - b) < 1e-9;

test('defaults: Front/Top/Right stacked, Perspective large, 50/50, thirds', () => {
  assert.deepEqual([...DEFAULT_LAYOUT.views], ['front', 'top', 'right', 'perspective']);
  assert.equal(DEFAULT_LAYOUT.columnFraction, 0.5);
  assert.ok(DEFAULT_LAYOUT.rowFractions.every((f) => close(f, 1 / 3)));
});

test('column fraction clamps so neither side collapses below the minimum', () => {
  const width = 1200;
  const min = MIN_PANE_WIDTH_PX / width;
  assert.ok(close(clampColumnFraction(0.01, width), min));
  assert.ok(close(clampColumnFraction(0.99, width), 1 - min));
  assert.ok(close(clampColumnFraction(0.4, width), 0.4));
  // Pointer position maps to the fraction, clamped the same way.
  assert.ok(close(columnFractionAt(300, width), 0.25));
  assert.ok(close(columnFractionAt(-50, width), min));
  assert.ok(close(columnFractionAt(5000, width), 1 - min));
});

test('minimum fraction shrinks on tiny layouts so every pane still fits', () => {
  // 300px wide: honouring 180px per side is impossible, so cap at half.
  assert.ok(close(minFraction(300, MIN_PANE_WIDTH_PX, 2), 0.5));
  assert.ok(close(clampColumnFraction(0.1, 300), 0.5));
  // 240px tall column: cap each row minimum at a third.
  assert.ok(close(minFraction(240, MIN_PANE_HEIGHT_PX, 3), 1 / 3));
});

test('resizing a horizontal separator only moves the two rows it divides', () => {
  const rows = resizeRows([1 / 3, 1 / 3, 1 / 3], 0, 0.1, 900);
  assert.ok(close(rows[0], 1 / 3 + 0.1));
  assert.ok(close(rows[1], 1 / 3 - 0.1));
  assert.ok(close(rows[2], 1 / 3)); // untouched
  assert.ok(close(rows.reduce((a, b) => a + b, 0), 1));

  const lower = resizeRows([0.5, 0.25, 0.25], 1, -0.05, 900);
  assert.ok(close(lower[0], 0.5)); // untouched
  assert.ok(close(lower[1], 0.2));
  assert.ok(close(lower[2], 0.3));
});

test('row resize clamps at the minimum pane height', () => {
  const height = 900;
  const min = MIN_PANE_HEIGHT_PX / height;
  const rows = resizeRows([1 / 3, 1 / 3, 1 / 3], 0, 10, height);
  assert.ok(close(rows[1], min));
  assert.ok(close(rows[0], 2 / 3 - min));
  const rowsUp = resizeRows([1 / 3, 1 / 3, 1 / 3], 1, -10, height);
  assert.ok(close(rowsUp[1], min));
  assert.ok(close(rowsUp[2], 2 / 3 - min));
});

test('double-click reset: column back to 50/50, row pair equalized locally', () => {
  assert.equal(resetColumnFraction(), 0.5);
  const rows = resetRowPair([0.6, 0.1, 0.3], 0);
  assert.ok(close(rows[0], 0.35) && close(rows[1], 0.35));
  assert.ok(close(rows[2], 0.3)); // third row and the other separator unmoved
  const lower = resetRowPair([0.6, 0.1, 0.3], 1);
  assert.ok(close(lower[0], 0.6));
  assert.ok(close(lower[1], 0.2) && close(lower[2], 0.2));
  // Resetting both separators from equal thirds is a no-op.
  assert.deepEqual(resetRowPair([1 / 3, 1 / 3, 1 / 3], 0), [1 / 3, 1 / 3, 1 / 3]);
});

test('normalizeLayout falls back per-part and renormalizes rows', () => {
  assert.deepEqual(normalizeLayout(null, VIEWS), {
    views: ['front', 'top', 'right', 'perspective'],
    activePane: 3,
    columnFraction: 0.5,
    rowFractions: [1 / 3, 1 / 3, 1 / 3],
    renderModes: ['solids', 'solids', 'solids', 'rendered'],
    showNormals: false,
    showPerspectiveCamera: false,
    gridVisible: [true, true, true, true],
    spotlightGrid: false,
    gridSettings: normalizeGridSettings(null),
    ghostSettings: normalizeGhostSettings(null),
    diagnosticSettings: { enabled: true, historySize: 100 },
    pivot: { enabled: false, point: [0, 0, 0] },
    collapsedOutlinerGroups: [],
    nestInstancesInOutliner: true,
    autoExpandLibrarySubtrees: false,
    collapsedOutlinerInstances: [],
    recentCommands: [],
    collapsedInspectorSections: ['mask', 'pivot'],
    walkScale: 1,
    unitSystem: 'metric',
  });
  const restored = normalizeLayout({
    views: ['rear', 'bogus', 'front', 'front'], // duplicates allowed
    activePane: 1,
    columnFraction: 0.35,
    rowFractions: [2, 1, 1],
  }, VIEWS);
  assert.deepEqual(restored.views, ['rear', 'top', 'front', 'front']);
  assert.equal(restored.activePane, 1);
  assert.ok(close(restored.columnFraction, 0.35));
  assert.deepEqual(restored.rowFractions, [0.5, 0.25, 0.25]);

  const junk = normalizeLayout({
    views: 'front', activePane: 9, columnFraction: Number.NaN,
    rowFractions: [0.5, -1, 0.5],
  }, VIEWS);
  assert.deepEqual(junk.views, ['front', 'top', 'right', 'perspective']);
  assert.equal(junk.activePane, 3);
  assert.equal(junk.columnFraction, 0.5);
  assert.ok(junk.rowFractions.every((f) => close(f, 1 / 3)));
});

test('clampRowFractions raises sub-minimum rows, keeps proportions otherwise', () => {
  // Tall column: already above minimum -> unchanged.
  assert.deepEqual(clampRowFractions([0.5, 0.25, 0.25], 900), [0.5, 0.25, 0.25]);
  // Short column (min = 120/480 = 0.25): middle row raised to the
  // minimum, deficit taken proportionally from the taller rows.
  const rows = clampRowFractions([0.5, 0.1, 0.4], 480);
  assert.ok(close(rows[1], 0.25));
  assert.ok(close(rows.reduce((a, b) => a + b, 0), 1));
  assert.ok(rows[0] > rows[2] && rows[2] >= 0.25);
});
