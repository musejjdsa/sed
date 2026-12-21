// Diagnostics log (app/diagnostics.js + Store recording) and the
// object-cleave regression behind it: Sampson's "Box 2 cleave"
// (export sed-scene__12.json, 12v/10 quad faces, watertight),
// cleaved in Top view from the top-center to the bottom-right
// corner. The polygon clip produced two watertight halves whose
// volume sum differed from the original by 3.8e-6 (slightly
// non-planar input faces fan-triangulate differently), the old
// 1e-6-relative validation rejected the clip, and the CSG
// half-space fallback recursed to a stack overflow — the cleave
// appeared to silently fail. Both halves must now cut cleanly,
// the fallback must not overflow, and the attempt must land in
// the diagnostics log with its snapped endpoints.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  appendDiagnostic, describeCleaveEndpoint, formatDiagnosticsText,
  normalizeDiagnosticSettings, trimDiagnostics,
} from '../src/app/diagnostics.js';
import { Store } from '../src/app/store.js';
import { cleavePlaneFromLine, halfSpaceBoxMesh } from '../src/model/cleave.js';
import { subtractMeshes } from '../src/model/csg.js';
import { isWatertight, signedVolume } from '../src/model/mesh-data.js';
import {
  cleaveObjects, deleteNode, meshInWorld, planeCrossesObjects,
} from '../src/model/scene-model.js';
import { normalizeLayout } from '../src/view/layout.js';
import { VIEWS } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import {
  normalizePreferenceCategory, PREFERENCE_CATEGORIES,
} from '../src/components/preferences-model.js';

// The orange item from the export, verbatim (local mesh + node
// position; world XZ x 0.13..1.0, z -0.90..0.71).
const box2CleaveScene = () => ({
  version: 1,
  roots: ['n6'],
  nextId: 7,
  materials: {},
  nextMaterialId: 1,
  nodes: {
    n6: {
      id: 'n6',
      kind: 'object',
      name: 'Box 2 cleave',
      position: [0.56528, 7.313227, -0.469989],
      rotationDeg: [0, 0, 0],
      color: '#f78c4f',
      materialId: null,
      maskFor: null,
      mesh: {
        vertices: [
          [-0.434598, -0.434598, -0.434598],
          [0.434598, -0.434598, -0.434598],
          [0.434598, 0.434598, -0.434598],
          [-0.434598, 0.434598, -0.434598],
          [-0.434598, -0.434598, 1.184413],
          [0.435, -0.434536, 1.184413],
          [0.43471, -0.434581, 0.013413],
          [-0.434598, -0.434598, 0.013413],
          [-0.434588, -8.18454, 0.013432],
          [-0.434588, -8.18454, -0.434579],
          [0.434608, -8.18454, -0.434579],
          [0.43472, -8.184523, 0.013432],
        ],
        faces: [
          [1, 0, 3, 2], [5, 6, 1, 2], [0, 7, 4, 3], [6, 5, 4, 7],
          [8, 9, 10, 11], [7, 0, 9, 8], [0, 1, 10, 9], [1, 6, 11, 10],
          [6, 7, 8, 11], [4, 5, 2, 3],
        ],
        faceMaterials: Array(10).fill(null),
      },
    },
  },
});

// Top view: screen up is -Z, so "top-center" is the midpoint of
// the z=-0.904587 edge and "bottom-right" is vertex 5's corner.
const TOP_CENTER = [0.56528, 7.747825, -0.904587];
const BOTTOM_RIGHT = [1.00028, 6.878691, 0.714424];

test('object cleave of Box 2 cleave top-center to bottom-right succeeds', () => {
  for (const end of [BOTTOM_RIGHT, [0.999878, 7, 0.714424]]) {
    const scene = box2CleaveScene();
    const original = signedVolume(scene.nodes.n6.mesh);
    const plane = cleavePlaneFromLine(TOP_CENTER, end, [0, 1, 0]);
    const result = cleaveObjects(scene, ['n6'], plane);
    assert.ok(result, 'cleave must not miss/fail');
    assert.equal(result.cleaved.length, 1);
    const halves = [scene.nodes.n6, scene.nodes[result.cleaved[0].newId]];
    for (const half of halves) {
      assert.ok(isWatertight(half.mesh), `${half.name} watertight`);
      assert.ok(signedVolume(half.mesh) > 0.1, 'both halves have volume');
    }
    const sum = halves.reduce(
      (total, half) => total + signedVolume(half.mesh), 0,
    );
    assert.ok(Math.abs(sum - original) < 1e-4,
      `volumes sum ${sum} vs original ${original}`);
  }
});

test('second cleave bottom-left to top-center cuts the remaining half', () => {
  // Sampson's follow-up sequence: cleave top-center to
  // bottom-right, delete the "cleave" piece, then cleave the
  // remainder from bottom-left (vertex 2) to top-center
  // (vertex 11). The second plane geometrically crosses the
  // remaining solid (XZ line from (0.131, 0.714) to
  // (0.565, -0.905) through both the upper footprint and the
  // long lower body), but it contains the first cut's cap line
  // x=0.565, z=-0.905 only to within 9.8e-6 — vertices 7/8 sat
  // that far off-plane, the micron slivers they produced failed
  // the clip, the CSG fallback produced nothing, and the store
  // misreported it as "line missed the selection".
  const scene = box2CleaveScene();
  const first = cleaveObjects(scene, ['n6'],
    cleavePlaneFromLine(TOP_CENTER, BOTTOM_RIGHT, [0, 1, 0]));
  assert.ok(first);
  deleteNode(scene, first.cleaved[0].newId);
  const remaining = signedVolume(scene.nodes.n6.mesh);
  assert.ok(Math.abs(remaining - 2.125728) < 1e-5,
    `remaining volume ${remaining}`);

  const start = [0.130682, 6.878629, 0.714424]; // vertex 2
  const end = [0.565285, -0.871313, -0.904568]; // vertex 11
  const plane = cleavePlaneFromLine(start, end, [0, 1, 0]);
  assert.ok(planeCrossesObjects(scene, ['n6'], plane),
    'plane crosses the remaining solid');
  const result = cleaveObjects(scene, ['n6'], plane);
  assert.ok(result, 'second cleave must cut, not miss');
  const halves = [scene.nodes.n6, scene.nodes[result.cleaved[0].newId]];
  for (const half of halves) {
    assert.ok(isWatertight(half.mesh), `${half.name} watertight`);
    assert.ok(signedVolume(half.mesh) > 0.1, 'both halves have volume');
  }
  const sum = halves.reduce(
    (total, half) => total + signedVolume(half.mesh), 0,
  );
  assert.ok(Math.abs(sum - remaining) < 1e-4,
    `volumes sum ${sum} vs remaining ${remaining}`);
});

test('CSG half-space fallback does not overflow on the same plane', () => {
  const scene = box2CleaveScene();
  const plane = cleavePlaneFromLine(TOP_CENTER, BOTTOM_RIGHT, [0, 1, 0]);
  const world = meshInWorld(scene, 'n6');
  // This exact subtraction recursed to a stack overflow before
  // the BSP depth cap.
  const result = subtractMeshes(world, [halfSpaceBoxMesh(plane, 1, 30)]);
  // The capped result may be approximate/garbage volume — the
  // cleave fallback rejects non-positive halves — but it must
  // return instead of overflowing the stack.
  assert.ok(Number.isFinite(result.volume));
});

test('diagnostic settings normalize: on by default, size clamped', () => {
  assert.deepEqual(normalizeDiagnosticSettings(null),
    { enabled: true, historySize: 100 });
  assert.deepEqual(normalizeDiagnosticSettings({ enabled: false }),
    { enabled: false, historySize: 100 });
  assert.equal(normalizeDiagnosticSettings({ historySize: 5 }).historySize, 10);
  assert.equal(
    normalizeDiagnosticSettings({ historySize: 99999 }).historySize, 1000);
  assert.equal(
    normalizeDiagnosticSettings({ historySize: 'junk' }).historySize, 100);
  assert.equal(
    normalizeDiagnosticSettings({ historySize: 42.6 }).historySize, 43);
});

test('ring buffer keeps last N, disabled records nothing, clear empties', () => {
  const settings = { enabled: true, historySize: 3 };
  const entries = [];
  for (let i = 0; i < 5; i += 1) {
    appendDiagnostic(entries, settings, {
      at: `2026-12-21T00:00:0${i}Z`,
      action: `Action ${i}`,
      outcome: 'success',
      details: `detail ${i}`,
    });
  }
  assert.deepEqual(entries.map((e) => e.action),
    ['Action 2', 'Action 3', 'Action 4']);
  appendDiagnostic(entries, { enabled: false, historySize: 3 }, {
    action: 'Nope', outcome: 'success',
  });
  assert.equal(entries.length, 3);
  trimDiagnostics(entries, { enabled: true, historySize: 2 });
  assert.deepEqual(entries.map((e) => e.action), ['Action 3', 'Action 4']);
  const text = formatDiagnosticsText(entries);
  assert.match(text, /Action 3: success — detail 3/);
  assert.ok(text.indexOf('Action 3') < text.indexOf('Action 4'),
    'export text is oldest first');
});

test('endpoint description names snap kind, vertex and edge', () => {
  assert.match(describeCleaveEndpoint({
    world: [1, 2, 3],
    snap: { kind: 'vertex', label: 'vertex 5 of Box 2 cleave', index: 5 },
  }), /vertex snap: vertex 5 of Box 2 cleave at \(1, 2, 3\)/);
  assert.match(describeCleaveEndpoint({
    world: [0.5, 0, -1],
    snap: {
      kind: 'midpoint',
      label: 'midpoint of edge 2–3 of Box 2 cleave',
      edge: [2, 3],
    },
  }), /midpoint snap: midpoint of edge 2–3/);
  assert.match(describeCleaveEndpoint({
    world: [0, 0, 0], snap: { kind: 'grid' },
  }), /grid snap/);
});

test('store records cleave outcome with snapped endpoints; prefs persist', () => {
  const store = new Store();
  store.scene = box2CleaveScene();
  store.selection = {
    nodes: ['n6'], elements: [], vertex: null, edge: null, face: null,
  };
  store.mode = 'object';
  const plane = cleavePlaneFromLine(TOP_CENTER, BOTTOM_RIGHT, [0, 1, 0]);
  const result = store.cleaveWithPlane(plane, {
    start: {
      world: TOP_CENTER,
      snap: {
        kind: 'midpoint',
        label: 'midpoint of edge 2–3 of Box 2 cleave',
        edge: [2, 3],
      },
    },
    end: {
      world: BOTTOM_RIGHT,
      snap: { kind: 'vertex', label: 'vertex 5 of Box 2 cleave', index: 5 },
    },
    view: 'top',
  });
  assert.ok(result);
  const entry = store.diagnostics.at(-1);
  assert.equal(entry.action, 'Object cleave');
  assert.equal(entry.outcome, 'success');
  assert.match(entry.details, /midpoint of edge 2–3/);
  assert.match(entry.details, /vertex 5 of Box 2 cleave/);
  assert.match(entry.details, /view top/);
  assert.match(entry.details, /plane normal/);
  assert.ok(entry.at, 'timestamped');

  // A missed cleave records refused, not silence.
  store.selection = {
    nodes: ['n6'], elements: [], vertex: null, edge: null, face: null,
  };
  const miss = cleavePlaneFromLine([50, 0, 50], [51, 0, 50], [0, 1, 0]);
  assert.equal(store.cleaveWithPlane(miss, null), null);
  assert.equal(store.diagnostics.at(-1).outcome, 'refused');

  // Settings: shrink trims, disable stops recording, clear empties.
  store.setDiagnosticSettings({ historySize: 10 });
  assert.equal(store.diagnosticSettings.historySize, 10);
  store.setDiagnosticSettings({ enabled: false });
  const count = store.diagnostics.length;
  store.recordDiagnostic('Undo', 'success', 'x');
  assert.equal(store.diagnostics.length, count);
  store.clearDiagnostics();
  assert.equal(store.diagnostics.length, 0);

  // Layout round-trip carries the settings (legacy saves default).
  const layout = normalizeLayout(
    { diagnosticSettings: { enabled: false, historySize: 25 } }, VIEWS,
  );
  assert.deepEqual(layout.diagnosticSettings,
    { enabled: false, historySize: 25 });
  assert.deepEqual(normalizeLayout({}, VIEWS).diagnosticSettings,
    { enabled: true, historySize: 100 });
});

test('diagnostics reachable from View menu and All Preferences', () => {
  const store = new Store();
  const menus = buildMenus(menuStateFromStore(store));
  const view = menus.find((menu) => menu.id === 'view');
  const item = view.items.find((i) => i.id === 'toggle-diagnostics');
  assert.ok(item, 'View > Diagnostics exists');
  assert.equal(item.checked, false);
  store.setDiagnosticsOpen(true);
  const reopened = buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'view')
    .items.find((i) => i.id === 'toggle-diagnostics');
  assert.equal(reopened.checked, true);
  assert.ok(PREFERENCE_CATEGORIES.some((c) => c.id === 'diagnostics'));
  assert.equal(normalizePreferenceCategory('diagnostics'), 'diagnostics');
});
