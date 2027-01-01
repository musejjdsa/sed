// Human scale figures (v1.71.0): billboard adult/child
// silhouettes, default heights 5'11" / 4'8", height editable,
// always facing the viewer, outline in Wireframe and solid
// with a distinct border in Solids/Rendered.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  FIGURE_DEFAULT_HEIGHTS, figureBillboardBasis, figureDetailLines,
  figureOutline, figurePlanParts, figureProportions, figureWidth,
  isFigurePickable,
  normalizeFigure,
} from '../src/model/figure.js';
import {
  addBox, addFigure, createScene, deleteNode, deserializeScene,
  duplicateNode, groupNodes, nodeBoundsWorld, sceneBoundsWorld,
  serializeScene,
} from '../src/model/scene-model.js';
import { groupCounts } from '../src/model/group-counts.js';
import { collectWalkTriangles } from '../src/model/walkthrough.js';
import { buildGlbExport } from '../src/model/gltf-export.js';
import { triangulatePolygon } from '../src/model/mesh-data.js';
import { Store } from '../src/app/store.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { isSceneEmpty } from '../src/components/empty-state-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const close = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('default heights are 5\'11" adult and 4\'8" child', () => {
  assert.ok(close(FIGURE_DEFAULT_HEIGHTS.adult, 1.8034));
  assert.ok(close(FIGURE_DEFAULT_HEIGHTS.child, 1.4224));
  const scene = createScene();
  const adult = addFigure(scene, { variant: 'adult' });
  const child = addFigure(scene, { variant: 'child' });
  assert.equal(scene.nodes[adult].height, 1.8034);
  assert.ok(close(scene.nodes[child].height, 1.4224));
  assert.equal(scene.nodes[adult].name, 'Adult 1');
  assert.equal(scene.nodes[child].name, 'Child 1');
  assert.deepEqual(scene.nodes[adult].position, [0, 0, 0]);
});

test('child proportions are not a scaled adult', () => {
  const adult = figureProportions('adult');
  const child = figureProportions('child');
  // Bigger head, lower crotch (shorter legs) relative to height.
  assert.ok(child.headHalfWidth > adult.headHalfWidth);
  assert.ok(child.chinY < adult.chinY);
  assert.ok(child.crotchY < adult.crotchY);
  assert.ok(child.shoulderY < adult.shoulderY);
});

test('outline spans feet to crown, symmetric, triangulates exactly', () => {
  for (const variant of ['adult', 'child']) {
    const outline = figureOutline(variant);
    const ys = outline.map(([, y]) => y);
    assert.equal(Math.min(...ys), 0);
    assert.equal(Math.max(...ys), 1);
    const xs = outline.map(([x]) => x);
    assert.ok(close(Math.max(...xs), -Math.min(...xs)));
    // Width derives from the outline's widest point.
    const node = { variant, height: 2 };
    assert.ok(close(figureWidth(node), 2 * Math.max(...xs) * 2));
    const area = Math.abs(outline.reduce((sum, [x, y], i) => {
      const [qx, qy] = outline[(i + 1) % outline.length];
      return sum + x * qy - qx * y;
    }, 0) / 2);
    const triangles = triangulatePolygon(
      outline.map(([x, y]) => [x, y, 0]),
    );
    const triArea = triangles.reduce((sum, tri) => {
      const [a, b, c] = tri.map((i) => outline[i]);
      return sum + Math.abs(
        (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]),
      ) / 2;
    }, 0);
    assert.ok(close(area, triArea, 1e-9), `${variant} fill area`);
    // Arm detail lines sit inside the silhouette span.
    for (const line of figureDetailLines(variant)) {
      for (const [x, y] of line) {
        assert.ok(Math.abs(x) < Math.max(...xs));
        assert.ok(y > 0.3 && y < 0.85);
      }
    }
  }
});

test('billboard basis faces the camera horizontally from any side', () => {
  const feet = [1, 0, 2];
  const cases = [
    { camera: [1, 1.7, 12], forward: [0, 0, 1], right: [1, 0, 0] },
    { camera: [1, 1.7, -8], forward: [0, 0, -1], right: [-1, 0, 0] },
    { camera: [11, 1.7, 2], forward: [1, 0, 0], right: [0, 0, -1] },
    { camera: [-9, 1.7, 2], forward: [-1, 0, 0], right: [0, 0, 1] },
  ];
  for (const { camera, forward, right } of cases) {
    const basis = figureBillboardBasis(feet, camera);
    assert.deepEqual(basis.forward, forward);
    assert.deepEqual(basis.right, right);
    assert.deepEqual(basis.up, [0, 1, 0]);
    assert.equal(basis.topDown, false);
    // Yaw aims local +Z along forward.
    assert.ok(close(Math.sin(basis.yaw), forward[0]));
    assert.ok(close(Math.cos(basis.yaw), forward[2]));
  }
  // Diagonal + high camera: still yaw-only, forward normalized.
  const diag = figureBillboardBasis(feet, [4, 9, 6]);
  assert.ok(close(Math.hypot(...diag.forward), 1));
  assert.equal(diag.forward[1], 0);
  // Directly overhead (Top view centre): plan territory.
  assert.equal(figureBillboardBasis(feet, [1, 10, 2]).topDown, true);
});

test('normalizeFigure sanitizes variant/height and drops mask fields', () => {
  const node = normalizeFigure({
    kind: 'figure', variant: 'giant', height: -3,
    maskFor: 'n1', intersectFor: 'n2',
  });
  assert.equal(node.variant, 'adult');
  assert.equal(node.height, FIGURE_DEFAULT_HEIGHTS.adult);
  assert.equal(node.maskFor, undefined);
  assert.equal(node.intersectFor, undefined);
  assert.equal(normalizeFigure({ variant: 'child', height: 99 }).height, 10);
});

test('pickable only in Object mode, On, unlocked', () => {
  const node = normalizeFigure({ kind: 'figure', variant: 'adult' });
  assert.equal(isFigurePickable(node), true);
  assert.equal(isFigurePickable(node, { mode: 'face' }), false);
  assert.equal(isFigurePickable(node, { locked: true }), false);
  assert.equal(isFigurePickable(node, { visibility: 'ghost' }), false);
  assert.equal(isFigurePickable(node, { visibility: 'off' }), false);
});

test('bounds stand on the feet point, width on both horizontal axes', () => {
  const scene = createScene();
  const id = addFigure(scene, { variant: 'adult', position: [1, 0, 2] });
  const bounds = nodeBoundsWorld(scene, id);
  const half = figureWidth(scene.nodes[id]) / 2;
  assert.ok(close(bounds.min[0], 1 - half));
  assert.ok(close(bounds.max[0], 1 + half));
  assert.equal(bounds.min[1], 0);
  assert.ok(close(bounds.max[1], 1.8034));
  assert.ok(close(bounds.min[2], 2 - half));
  assert.ok(close(bounds.max[2], 2 + half));
  // Scene bounds (Frame with no selection) include figures.
  assert.ok(sceneBoundsWorld(scene));
  assert.equal(isSceneEmpty(scene), false);
});

test('duplicate/group/delete/serialize round-trip', () => {
  const scene = createScene();
  const box = addBox(scene, { position: [3, 1, 0] });
  const adult = addFigure(scene, { variant: 'adult', position: [0, 0, 0] });
  scene.nodes[adult].height = 1.9;
  const copy = duplicateNode(scene, adult, [1, 0, 0]);
  assert.equal(scene.nodes[copy].kind, 'figure');
  assert.equal(scene.nodes[copy].height, 1.9);
  assert.equal(scene.nodes[copy].name, 'Adult 1 (1)');
  assert.deepEqual(scene.nodes[copy].position, [1, 0, 0]);
  const group = groupNodes(scene, [box, adult, copy]);
  assert.equal(groupCounts(scene, group).totalFigures, 2);
  assert.equal(groupCounts(scene, group).totalObjects, 1);
  const restored = deserializeScene(serializeScene(scene));
  const figures = Object.values(restored.nodes)
    .filter((node) => node.kind === 'figure');
  assert.equal(figures.length, 2);
  assert.ok(figures.every((node) => node.height === 1.9));
  deleteNode(scene, copy);
  assert.equal(scene.nodes[copy], undefined);
});

test('figures never collide in Walkthrough and are excluded from GLB', () => {
  const scene = createScene();
  addBox(scene, { position: [0, 1, 0] });
  addFigure(scene, { variant: 'adult', position: [5, 0, 5] });
  const triangles = collectWalkTriangles(scene);
  assert.ok(triangles.length > 0);
  assert.ok(triangles.every((tri) => tri.nodeId !== undefined));
  const { summary } = buildGlbExport(scene);
  assert.equal(summary.excludedFigures, 1);
  assert.equal(summary.objects, 1);
});

test('store: add lands in current view on y=0, height edits undo', () => {
  const store = new Store();
  store.activePaneInfo = () => ({
    view: 'right', center: [2, 3, -4], u: [0, 0, -1], v: [0, 1, 0],
  });
  const adult = store.addAdultFigure();
  assert.deepEqual(store.scene.nodes[adult].position, [2, 0, -4]);
  assert.deepEqual(store.selection.nodes, [adult]);
  const child = store.addChildFigure();
  // Successive figures step along the view's right (-Z here).
  assert.deepEqual(store.scene.nodes[child].position, [2, 0, -4.65]);
  assert.equal(store.setFigureHeight(adult, 2), true);
  assert.equal(store.scene.nodes[adult].height, 2);
  assert.equal(store.setFigureHeight(adult, 2), false); // no history
  assert.equal(store.setFigureHeight(adult, -1), false);
  store.undo();
  assert.equal(store.scene.nodes[adult].height, FIGURE_DEFAULT_HEIGHTS.adult);
  store.setFigureHeight(child, 1.6);
  assert.equal(store.resetFigureHeight(child), true);
  assert.ok(close(
    store.scene.nodes[child].height, FIGURE_DEFAULT_HEIGHTS.child,
  ));
});

test('store: figures cannot be mask/Intersection modifier or target', () => {
  const store = new Store();
  const figure = store.addAdultFigure();
  const [box] = Object.values(store.scene.nodes)
    .filter((node) => node.kind === 'object').map((node) => node.id);
  store.setMaskFor(figure, box);
  assert.equal(store.scene.nodes[figure].maskFor, undefined);
  store.setMaskFor(box, figure);
  assert.equal(store.scene.nodes[box].maskFor ?? null, null);
  store.setIntersectFor(box, figure);
  assert.equal(store.scene.nodes[box].intersectFor ?? null, null);
});

test('menu offers Add Adult/Child Figure', () => {
  const menus = buildMenus(menuStateFromStore(new Store()));
  const model = menus.find((menu) => menu.id === 'model');
  const labels = model.items.map((item) => item.label);
  assert.ok(labels.includes('Add Adult Figure'));
  assert.ok(labels.includes('Add Child Figure'));
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /'add-adult-figure': \(\) => store\.addAdultFigure\(\)/);
  assert.match(app, /'add-child-figure': \(\) => store\.addChildFigure\(\)/);
});

test('wiring: billboard render modes, plan view, picking, inspector height', () => {
  const view = source('../src/view/three-view.js');
  assert.match(view, /buildFigure\(/);
  assert.match(view, /updateFigureBillboards\(\)/);
  // Wireframe outline only; solid fill otherwise.
  assert.match(view, /visible: !wireframe/);
  // Top/Bottom plan swap: shoulders/head/feet, rings readable
  // from below (depth-test off), shown representation picks.
  assert.match(view, /rig\.view === 'top'/);
  assert.match(view, /plan\.visible = topDown/);
  assert.match(view, /figurePlanParts\(node\)/);
  assert.match(view, /planRingMaterial\.depthTest = false/);
  assert.match(view, /mesh\.parent\?\.visible/);
  assert.match(view, /pickFigure\(ndc\)/);
  const controller = source('../src/app/controller.js');
  assert.match(controller, /pickFigure\(ndc\)/);
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /data-figure-height/);
  assert.match(inspector, /unit-system="\$\{unitSystem\}"/);
  assert.match(inspector, /setFigureHeight/);
});

test('plan parts: shoulders ellipse, centred head, symmetric feet', () => {
  for (const variant of ['adult', 'child']) {
    const height = FIGURE_DEFAULT_HEIGHTS[variant];
    const node = { variant, height };
    const parts = figurePlanParts(node);
    const p = figureProportions(variant);
    // Shoulders span the sprite width, depth front-to-back.
    assert.ok(close(parts.shoulders.radiusX * 2, figureWidth(node)));
    assert.ok(close(parts.shoulders.radiusZ, p.shoulderDepthHalf * height));
    assert.deepEqual(parts.shoulders.center, [0, 0]);
    // Head is a centred circle inside the shoulders.
    assert.deepEqual(parts.head.center, [0, 0]);
    assert.ok(close(parts.head.radiusX, parts.head.radiusZ));
    assert.ok(close(parts.head.radiusX, p.headHalfWidth * height));
    assert.ok(parts.head.radiusX < parts.shoulders.radiusX);
    // Feet: mirrored pair under the hips, longer than wide,
    // peeking past the shoulder depth heel and toe (no facing,
    // so top and bottom read the same).
    assert.equal(parts.feet.length, 2);
    const [left, right] = parts.feet;
    assert.ok(close(left.center[0], -right.center[0]));
    assert.equal(left.center[1], 0);
    assert.equal(right.center[1], 0);
    assert.ok(right.radiusZ > right.radiusX);
    assert.ok(right.radiusZ > parts.shoulders.radiusZ);
    assert.ok(close(right.radiusZ * 2, p.footLength * height));
    assert.ok(right.center[0] + right.radiusX
      <= parts.shoulders.radiusX + 1e-9);
    // Outlines are closed loops on their ellipses, symmetric
    // in both axes.
    for (const part of [parts.shoulders, parts.head, ...parts.feet]) {
      assert.ok(part.outline.length >= 24);
      for (const [x, z] of part.outline) {
        const norm = ((x - part.center[0]) / part.radiusX) ** 2
          + ((z - part.center[1]) / part.radiusZ) ** 2;
        assert.ok(close(norm, 1, 1e-9));
      }
      const xs = part.outline.map(([x]) => x);
      const zs = part.outline.map(([, z]) => z);
      assert.ok(close(Math.max(...xs) - part.center[0],
        part.center[0] - Math.min(...xs)));
      assert.ok(close(Math.max(...zs), -Math.min(...zs)));
    }
  }
});

test('plan proportions: child head relatively bigger, feet shorter', () => {
  const adult = figurePlanParts({ variant: 'adult', height: 1 });
  const child = figurePlanParts({ variant: 'child', height: 1 });
  assert.ok(child.head.radiusX > adult.head.radiusX);
  assert.ok(child.head.radiusX / child.shoulders.radiusX
    > adult.head.radiusX / adult.shoulders.radiusX);
  assert.ok(child.feet[0].radiusZ < adult.feet[0].radiusZ);
  // Plan scales linearly with the height field.
  const tall = figurePlanParts({ variant: 'adult', height: 2 });
  assert.ok(close(tall.shoulders.radiusX, adult.shoulders.radiusX * 2));
  assert.ok(close(tall.head.radiusX, adult.head.radiusX * 2));
  assert.ok(close(tall.feet[1].center[0], adult.feet[1].center[0] * 2));
});
