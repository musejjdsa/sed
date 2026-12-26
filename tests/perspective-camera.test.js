// Perspective Camera in Ortho Views (v1.43.0): frustum geometry
// (position marker basis, near/target rectangles, view
// direction), multiple-Perspective-pane descriptors, setting
// persistence, menu + All Preferences > General wiring, and the
// ortho-only depth-test-off overlay rendering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  perspectiveCameraColor, perspectiveCameraDescriptors,
  perspectiveCameraFrustum, perspectiveCameraState,
} from '../src/view/perspective-camera.js';
import { normalizeLayout } from '../src/view/layout.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { Store } from '../src/app/store.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => close(c, b[i], eps));
const dot = (a, b) => a.reduce((sum, c, i) => sum + c * b[i], 0);
const sub = (a, b) => a.map((c, i) => c - b[i]);

test('frustum: basis, target-plane rectangle, direction line', () => {
  // Camera at +Z looking at the origin, 90° FOV, square aspect:
  // at the 10m target plane the half-extent is exactly 10m.
  const frustum = perspectiveCameraFrustum({
    paneId: 3, position: [0, 0, 10], target: [0, 0, 0],
    fov: 90, aspect: 1,
  });
  assert.equal(frustum.label, 'Perspective · Pane 4');
  assert.ok(closeVec(frustum.forward, [0, 0, -1]));
  assert.ok(closeVec(frustum.right, [1, 0, 0]));
  assert.ok(closeVec(frustum.up, [0, 1, 0]));
  assert.equal(frustum.distance, 10);
  // Top-left, top-right, bottom-right, bottom-left.
  assert.ok(closeVec(frustum.farCorners[0], [-10, 10, 0]));
  assert.ok(closeVec(frustum.farCorners[1], [10, 10, 0]));
  assert.ok(closeVec(frustum.farCorners[2], [10, -10, 0]));
  assert.ok(closeVec(frustum.farCorners[3], [-10, -10, 0]));
  // Near rectangle: same shape, scaled by nearDistance/distance,
  // centred on the view axis between camera and target.
  assert.ok(frustum.nearDistance > 0
    && frustum.nearDistance < frustum.distance / 3 + 1e-12);
  const nearCentre = frustum.nearCorners
    .reduce((sum, c) => sum.map((v, i) => v + c[i] / 4), [0, 0, 0]);
  assert.ok(closeVec(
    nearCentre, [0, 0, 10 - frustum.nearDistance],
  ));
  const nearHalfWidth = Math.abs(frustum.nearCorners[1][0]);
  assert.ok(close(nearHalfWidth, frustum.nearDistance)); // tan(45°) = 1
  // Segments: 4 cone edges + 4 near + 4 far rectangle edges +
  // 1 centre direction = 13 segments, all finite; the last
  // segment is camera -> target exactly.
  assert.equal(frustum.positions.length, 13 * 2 * 3);
  assert.ok(frustum.positions.every(Number.isFinite));
  assert.deepEqual(frustum.positions.slice(-6), [0, 0, 10, 0, 0, 0]);
  // Cone edges start at the camera position.
  for (let i = 0; i < 4; i += 1) {
    assert.deepEqual(
      frustum.positions.slice(i * 6, i * 6 + 3), [0, 0, 10],
    );
    assert.ok(closeVec(
      frustum.positions.slice(i * 6 + 3, i * 6 + 6),
      frustum.farCorners[i],
    ));
  }
});

test('frustum: aspect widens, orbit angle basis stays orthonormal', () => {
  const wide = perspectiveCameraFrustum({
    paneId: 0, position: [6, 4, 8], target: [1, 1, 0],
    fov: 45, aspect: 2,
  });
  for (const axis of [wide.forward, wide.right, wide.up]) {
    assert.ok(close(Math.hypot(...axis), 1));
  }
  assert.ok(close(dot(wide.forward, wide.right), 0));
  assert.ok(close(dot(wide.forward, wide.up), 0));
  assert.ok(close(dot(wide.right, wide.up), 0));
  // Forward aims from the camera position at the target.
  const toTarget = sub(wide.target, wide.position);
  const length = Math.hypot(...toTarget);
  assert.ok(closeVec(wide.forward, toTarget.map((c) => c / length)));
  // Far rectangle: width = aspect x height, centred on target.
  const [tl, tr, br] = wide.farCorners;
  const width = Math.hypot(...sub(tr, tl));
  const height = Math.hypot(...sub(br, tr));
  assert.ok(close(width / height, 2, 1e-9));
  const centre = wide.farCorners
    .reduce((sum, c) => sum.map((v, i) => v + c[i] / 4), [0, 0, 0]);
  assert.ok(closeVec(centre, wide.target));
  // Looking straight down: world-Y up degenerates, basis still
  // orthonormal via the fallback.
  const down = perspectiveCameraFrustum({
    paneId: 1, position: [0, 10, 0], target: [0, 0, 0],
    fov: 45, aspect: 1.5,
  });
  assert.ok(closeVec(down.forward, [0, -1, 0]));
  assert.ok(close(Math.hypot(...down.right), 1));
  assert.ok(close(Math.hypot(...down.up), 1));
  assert.ok(close(dot(down.right, down.up), 0));
});

test('descriptors: every Perspective pane, ortho panes excluded', () => {
  const entries = [
    {
      paneId: 0, viewType: 'front', position: [0, 0, 9],
      target: [0, 0, 0], fov: 45, aspect: 1,
    },
    {
      paneId: 1, viewType: 'perspective', position: [5, 3, 5],
      target: [0, 1, 0], fov: 45, aspect: 0.8,
    },
    {
      paneId: 3, viewType: 'perspective', position: [-4, 2, 6],
      target: [0, 1, 0], fov: 45, aspect: 1.6,
    },
    { // junk Perspective entry drops out, never throws
      paneId: 2, viewType: 'perspective', position: [0, 0, 0],
      target: [0, 0, 0], fov: 45, aspect: 1,
    },
  ];
  const descriptors = perspectiveCameraDescriptors(entries);
  assert.deepEqual(descriptors.map((d) => d.paneId), [1, 3]);
  assert.deepEqual(
    descriptors.map((d) => d.label),
    ['Perspective · Pane 2', 'Perspective · Pane 4'],
  );
  // Distinct colours per camera, cycling safely.
  assert.notEqual(perspectiveCameraColor(0), perspectiveCameraColor(1));
  assert.equal(perspectiveCameraColor(4), perspectiveCameraColor(0));
  assert.equal(perspectiveCameraColor(-1), perspectiveCameraColor(3));
  // Junk state/frustum inputs are null, not crashes.
  assert.equal(perspectiveCameraState(null), null);
  assert.equal(perspectiveCameraState({
    paneId: 0, position: [0, 0, Number.NaN], target: [0, 0, 0],
    fov: 45, aspect: 1,
  }), null);
  assert.equal(perspectiveCameraFrustum(null), null);
  assert.deepEqual(perspectiveCameraDescriptors(null), []);
});

test('setting: store toggle emits once, layout persists it', () => {
  const store = new Store();
  assert.equal(store.showPerspectiveCamera, false);
  const kinds = [];
  store.addEventListener('change', ({ detail }) => kinds.push(detail.kind));
  store.setShowPerspectiveCamera(true);
  store.setShowPerspectiveCamera(true); // no-op, no extra event
  assert.equal(store.showPerspectiveCamera, true);
  assert.deepEqual(kinds, ['perspective-camera']);
  store.setShowPerspectiveCamera(false);
  assert.deepEqual(kinds, ['perspective-camera', 'perspective-camera']);

  assert.equal(normalizeLayout(null, VIEWS).showPerspectiveCamera, false);
  assert.equal(
    normalizeLayout({ showPerspectiveCamera: true }, VIEWS)
      .showPerspectiveCamera,
    true,
  );
  // Old saved layouts (no field) and junk values default to off.
  assert.equal(normalizeLayout({}, VIEWS).showPerspectiveCamera, false);
  assert.equal(
    normalizeLayout({ showPerspectiveCamera: 'yes' }, VIEWS)
      .showPerspectiveCamera,
    false,
  );
});

test('menu + preferences: View checkbox and General toggle wired', () => {
  const store = new Store();
  const viewItems = () => buildMenus(menuStateFromStore(store))
    .find((m) => m.id === 'view').items;
  let entry = viewItems()
    .find((i) => i.id === 'toggle-perspective-camera');
  assert.equal(entry.label, 'Perspective Camera in Ortho Views');
  assert.equal(entry.kind, 'checkbox');
  assert.equal(entry.checked, false);
  store.setShowPerspectiveCamera(true);
  entry = viewItems().find((i) => i.id === 'toggle-perspective-camera');
  assert.equal(entry.checked, true);

  const prefs = source('../src/components/preferences-dialog.js');
  assert.match(prefs, /data-show-perspective-camera/);
  assert.match(prefs, /Show Perspective Camera in Ortho Views/);
  assert.match(prefs, /store\.setShowPerspectiveCamera\(event\.target\.checked\)/);
  // The General category hosts it (before the Theme section).
  const general = prefs.slice(prefs.indexOf("this._category === 'general'"));
  assert.ok(
    general.indexOf('data-show-perspective-camera')
      < general.indexOf('>Theme<'),
  );
});

test('wiring: provider, live navigation refresh, ortho-only overlay', () => {
  const app = source('../src/components/modeler-app.js');
  // Provider reads every pane live; only Perspective panes pass
  // the descriptor filter (perspective-camera.js, tested above).
  assert.match(app, /this\.store\.perspectiveCameras = \(\) =>/);
  assert.match(app, /perspectiveCameraDescriptors\(/);
  assert.match(app, /position: pane\.rig\.perspCamera\.position\.toArray\(\)/);
  assert.match(app, /target: pane\.rig\.orbitTarget\.toArray\(\)/);
  // Setting persists through the layout and rebuilds overlays.
  assert.match(app, /kind === 'perspective-camera'/);
  assert.match(app, /this\.layout\.showPerspectiveCamera = this\.store\.showPerspectiveCamera/);
  assert.match(app, /'toggle-perspective-camera':/);
  // Camera moves (controller hook + pane zoom + view switch +
  // resize aspect) refresh the ortho overlays.
  assert.match(app, /onCameraChange: \(\) => this\.refreshPerspectiveCameraOverlays\(id\)/);
  assert.match(app, /pane\.view\.onCameraChange = /);

  const controller = source('../src/app/controller.js');
  // Wheel zoom, frame, pan, and orbit all notify.
  assert.equal(
    controller.match(/this\.notifyCameraChange\(\);/g)?.length, 4,
  );

  const view = source('../src/view/three-view.js');
  // Ortho panes only, never the Perspective pane itself.
  assert.match(
    view,
    /if \(!this\.store\.showPerspectiveCamera \|\| !this\.rig\.isOrtho\) return;/,
  );
  // Depth-test off throughout the camera overlay, labelled.
  const overlay = view.slice(
    view.indexOf('rebuildPerspectiveCameraOverlay()'),
    view.indexOf('// --- picking'),
  );
  assert.ok((overlay.match(/depthTest: false/g) ?? []).length >= 4);
  assert.match(overlay, /perspectiveCameraLabelTexture\(frustum\.label, color\)/);
  assert.match(overlay, /new THREE\.LineSegments\(lineGeometry, lineMaterial\)/);
  assert.match(overlay, /ConeGeometry/); // view-direction cone
});
