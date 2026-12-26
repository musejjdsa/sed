import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PIE_DEAD_ZONE, PIE_RADIUS, PIE_SLICES, clampPieCenter,
  isCurrentSlice, pieAngleAt, piePoint, pieSectorPath, pieSliceAt,
} from '../src/components/pie-menu-model.js';
import { buildMenus } from '../src/components/menu-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const at = (angle, radius = 80) => piePoint(angle, radius);

test('pie: eight slices, modes top half, gizmos bottom half', () => {
  assert.equal(PIE_SLICES.length, 8);
  const modes = PIE_SLICES.filter((s) => s.kind === 'mode');
  const gizmos = PIE_SLICES.filter((s) => s.kind === 'gizmo');
  assert.deepEqual(modes.map((s) => s.value),
    ['object', 'vertex', 'edge', 'face']);
  assert.deepEqual(gizmos.map((s) => s.value).sort(),
    ['move', 'rotate', 'scale', null].sort());
  for (const slice of modes) assert.ok(Math.abs(slice.angle) < 90);
  for (const slice of gizmos) assert.ok(Math.abs(slice.angle) > 90);
  // No two slices share a sector.
  assert.equal(new Set(PIE_SLICES.map((s) => s.angle)).size, 8);
});

test('pie: slice lookup by direction, dead zone at centre', () => {
  for (const slice of PIE_SLICES) {
    const [dx, dy] = at(slice.angle);
    assert.equal(pieSliceAt(dx, dy)?.id, slice.id);
  }
  // Flicks: up-ish vertex/edge, down rotate, left select, right face.
  assert.equal(pieSliceAt(0, -80)?.value, 'vertex'); // boundary -> first match sector
  assert.equal(pieSliceAt(0, 80)?.value, 'rotate');
  assert.equal(pieSliceAt(-80, 0)?.value, null); // Select gizmo
  assert.equal(pieSliceAt(-80, 0)?.kind, 'gizmo');
  assert.equal(pieSliceAt(80, 0)?.value, 'face');
  assert.equal(pieSliceAt(0, 0), null);
  assert.equal(pieSliceAt(PIE_DEAD_ZONE - 1, 0), null);
  assert.equal(pieAngleAt(Number.NaN, 0), null);
});

test('pie: sector paths are annular and label points sit on the ring', () => {
  for (const slice of PIE_SLICES) {
    const path = pieSectorPath(slice);
    assert.match(path, /^M .* A 118 118 0 0 1 .* A 30 30 0 0 0 .* Z$/);
    const [lx, ly] = at(slice.angle, 82);
    assert.ok(Math.abs(Math.hypot(lx, ly) - 82) < 1e-9);
  }
  assert.equal(PIE_RADIUS, 118);
});

test('pie: centre clamps inside the viewport, small viewports centre', () => {
  assert.deepEqual(clampPieCenter(0, 0, 1200, 800), [126, 126]);
  assert.deepEqual(clampPieCenter(1200, 800, 1200, 800), [1074, 674]);
  assert.deepEqual(clampPieCenter(600, 400, 1200, 800), [600, 400]);
  assert.deepEqual(clampPieCenter(10, 10, 200, 200), [100, 100]);
});

test('pie: current mode/gizmo marking', () => {
  const byId = Object.fromEntries(PIE_SLICES.map((s) => [s.id, s]));
  assert.ok(isCurrentSlice(byId['mode-face'], 'face', 'move'));
  assert.ok(!isCurrentSlice(byId['mode-face'], 'object', 'move'));
  assert.ok(isCurrentSlice(byId['gizmo-move'], 'face', 'move'));
  assert.ok(isCurrentSlice(byId['gizmo-select'], 'face', null));
  assert.ok(!isCurrentSlice(byId['gizmo-select'], 'face', 'move'));
});

test('pie: View menu entry, Alt+Q wiring, dispatch', () => {
  const menus = buildMenus({ deleteLabel: 'Delete' });
  const view = menus.find((menu) => menu.id === 'view');
  const entry = view.items.find((item) => item.id === 'pie-menu');
  assert.equal(entry.label, 'Mode / Gizmo Pie Menu');
  assert.equal(entry.shortcut, 'Alt+Q');

  const app = source('../src/components/modeler-app.js');
  assert.match(app, /<pie-menu><\/pie-menu>/);
  assert.match(app, /pie-menu-action/);
  assert.match(app, /setMode\(detail\.value\)/);
  assert.match(app, /setGizmoMode\(detail\.value\)/);
  assert.match(app, /altHeld: true/);
  assert.match(source('../src/components/register.js'),
    /'pie-menu': PieMenu/);
  const pie = source('../src/components/pie-menu.js');
  assert.match(pie, /Escape/);
  assert.match(pie, /event\.key !== 'Alt'/);
});
