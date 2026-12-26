// Align / Center in View (v1.42.0): active (last-selected) node
// moves to the stationary references' combined bbox on the two
// view-plane axes only; screen-edge semantics per view.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import {
  addBox, addReference, createScene, groupNodes, nodeBoundsWorld,
  worldPosition,
} from '../src/model/scene-model.js';
import {
  planAlignInView, planDistributeInView,
} from '../src/model/align.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';

const centre = (bounds) => bounds.min.map(
  (min, axis) => (min + bounds.max[axis]) / 2,
);

// Two reference boxes spanning x [-5,5], y [0,4], z [-3,3]
// (combined centre [0,2,0]) plus a moving box far away.
const setup = () => {
  const store = new Store();
  store.scene = createScene();
  const a = addBox(store.scene, { name: 'Ref A', position: [-4, 1, -2] });
  const b = addBox(store.scene, { name: 'Ref B', position: [4, 3, 2] });
  const moving = addBox(store.scene, { name: 'Moving', position: [10, 5, 10] });
  return { store, a, b, moving };
};

test('align: Top view centers X/Z exactly, Y depth untouched, refs unmoved', () => {
  const { store, a, b, moving } = setup();
  const refBefore = [a, b].map((id) => worldPosition(store.scene, id));
  store.setView('top');
  store.selectNodes([a, b]);
  store.toggleNode(moving); // last selected = active/moving
  assert.equal(store.selection.activeNodeId, moving);
  const history = store.undoStack.length;
  const plan = store.alignSelectedInView('center');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.delta, [-10, 0, -10]);
  assert.deepEqual(worldPosition(store.scene, moving), [0, 5, 0]);
  assert.deepEqual(centre(nodeBoundsWorld(store.scene, moving)), [0, 5, 0]);
  assert.deepEqual(
    [a, b].map((id) => worldPosition(store.scene, id)), refBefore,
    'reference objects do not move',
  );
  assert.equal(store.undoStack.length, history + 1, 'one undo step');
  store.undo();
  assert.deepEqual(worldPosition(store.scene, moving), [10, 5, 10]);
});

test('align: Front view centers X/Y exactly, Z depth untouched', () => {
  const { store, a, b, moving } = setup();
  store.setView('front');
  store.selectNodes([a, b, moving]);
  const plan = store.alignSelectedInView('center');
  assert.deepEqual(plan.delta, [-10, -3, 0]);
  assert.deepEqual(worldPosition(store.scene, moving), [0, 2, 10]);
});

test('align: reference may be a group; moving node may be a group', () => {
  const { store, a, b, moving } = setup();
  const refGroup = groupNodes(store.scene, [a, b]);
  const other = addBox(store.scene, { name: 'Other', position: [12, 5, 10] });
  const movingGroup = groupNodes(store.scene, [moving, other]);
  store.setView('top');
  store.selectNodes([refGroup, movingGroup]);
  const plan = store.alignSelectedInView('center');
  assert.equal(plan.ok, true);
  // Moving group bbox x [9,13] centre 11, z [9,11] centre 10.
  assert.deepEqual(plan.delta, [-11, 0, -10]);
  assert.deepEqual(centre(nodeBoundsWorld(store.scene, movingGroup)), [0, 5, 0]);
});

test('align: edge alignment is screen edges (Right view left = max Z)', () => {
  const { store, a, b, moving } = setup();
  store.setView('right'); // screen right = -Z, up = +Y
  store.selectNodes([a, b, moving]);
  // Align Left: moving max-Z edge (11) to reference max-Z edge (3).
  let plan = store.alignSelectedInView('horizontal-min');
  assert.deepEqual(plan.delta, [0, 0, -8]);
  assert.equal(nodeBoundsWorld(store.scene, moving).max[2], 3);
  // Align Top: moving max-Y edge to reference max-Y edge (4).
  plan = store.alignSelectedInView('vertical-max');
  assert.deepEqual(plan.delta, [0, -2, 0]);
  assert.equal(nodeBoundsWorld(store.scene, moving).max[1], 4);
  // Align Right: moving min-Z edge to reference min-Z edge (-3).
  plan = store.alignSelectedInView('horizontal-max');
  assert.equal(nodeBoundsWorld(store.scene, moving).min[2], -3);
  // Align Bottom: moving min-Y edge to reference min-Y edge (0).
  plan = store.alignSelectedInView('vertical-min');
  assert.equal(nodeBoundsWorld(store.scene, moving).min[1], 0);
});

test('align: Top view vertical edges are screen top/bottom (-Z up)', () => {
  const { store, a, b, moving } = setup();
  store.setView('top');
  store.selectNodes([a, b, moving]);
  // Align Top on screen = minimum-Z edges: moving 9 -> reference -3.
  const plan = store.alignSelectedInView('vertical-max');
  assert.deepEqual(plan.delta, [0, 0, -12]);
  assert.equal(nodeBoundsWorld(store.scene, moving).min[2], -3);
});

test('align: parent-adjusted move inside a rotated group lands exact', () => {
  const { store, a, b, moving } = setup();
  const mate = addBox(store.scene, { name: 'Mate', position: [14, 5, 10] });
  const group = groupNodes(store.scene, [moving, mate]);
  store.scene.nodes[group].rotationDeg = [0, 90, 0];
  const before = worldPosition(store.scene, moving);
  store.setView('front');
  store.selectNodes([a, b, moving]);
  const plan = store.alignSelectedInView('center');
  assert.equal(plan.ok, true);
  const bounds = nodeBoundsWorld(store.scene, moving);
  assert.deepEqual(centre(bounds).slice(0, 2), [0, 2]);
  assert.equal(worldPosition(store.scene, moving)[2], before[2], 'depth kept');
});

test('align: reference plane can move; locked reference refuses', () => {
  const { store, a, b } = setup();
  const plane = addReference(store.scene, {
    name: 'Ref plane', aspect: 1, width: 2, position: [8, 2, 0],
  });
  store.setView('front');
  store.selectNodes([a, b, plane]);
  const plan = store.alignSelectedInView('center');
  assert.equal(plan.ok, true);
  assert.deepEqual(centre(nodeBoundsWorld(store.scene, plane)).slice(0, 2), [0, 2]);

  store.scene.nodes[plane].locked = true;
  store.selectNodes([a, plane]);
  const history = store.undoStack.length;
  const refused = store.alignSelectedInView('horizontal-min');
  assert.equal(refused.ok, false);
  assert.match(store.status, /locked/);
  assert.equal(store.undoStack.length, history);
});

test('align: refusals — perspective, <2 selected, element selection', () => {
  const { store, a, b, moving } = setup();
  store.setView('perspective');
  store.selectNodes([a, b, moving]);
  let history = store.undoStack.length;
  assert.equal(store.alignSelectedInView('center').ok, false);
  assert.match(store.status, /orthographic/);
  assert.deepEqual(worldPosition(store.scene, moving), [10, 5, 10]);
  assert.equal(store.undoStack.length, history);

  store.setView('top');
  store.selectNodes([moving]);
  history = store.undoStack.length;
  assert.equal(store.alignSelectedInView('center').ok, false);
  assert.match(store.status, /Shift-select the object to move last/);
  assert.equal(store.undoStack.length, history);

  store.selectElements([
    { kind: 'face', nodeId: a, index: 0 },
    { kind: 'face', nodeId: moving, index: 0 },
  ]);
  assert.equal(store.alignSelectedInView('center').ok, false);
  assert.match(store.status, /whole objects/);
});

test('align: already aligned is a no-op with no history', () => {
  const { store, a, b, moving } = setup();
  store.scene.nodes[moving].position = [0, 5, 0];
  store.setView('top');
  store.selectNodes([a, b, moving]);
  const history = store.undoStack.length;
  const plan = store.alignSelectedInView('center');
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, false);
  assert.match(store.status, /already aligned/);
  assert.equal(store.undoStack.length, history);
});

test('align: active tracking follows last touch', () => {
  const { store, a, b, moving } = setup();
  store.selectNodes([a, b, moving]);
  assert.equal(store.selection.activeNodeId, moving);
  store.toggleNode(a); // remove a (not active)
  assert.equal(store.selection.activeNodeId, moving);
  store.toggleNode(a); // re-add a -> active
  assert.equal(store.selection.activeNodeId, a);
  store.addNodeToSelection(b); // already selected, last touched
  assert.equal(store.selection.activeNodeId, b);
  store.toggleNode(b); // remove active -> fallback last remaining
  assert.equal(store.selection.activeNodeId, a);
  store.clearSelection();
  assert.equal(store.selection.activeNodeId, null);
});

test('align: plan refuses overlapping active/reference', () => {
  const { store, a, b } = setup();
  const group = groupNodes(store.scene, [a, b]);
  const plan = planAlignInView(store.scene, [group, a], 'top', 'center', a);
  // normalizeNodeSelection drops the child, leaving <2.
  assert.equal(plan.ok, false);
});

test('align: Edit + Model menus carry the Align submenu', () => {
  const { store, a, b, moving } = setup();
  let menus = buildMenus(menuStateFromStore(store));
  for (const menuId of ['edit', 'model']) {
    const align = menus.find((m) => m.id === menuId).items
      .find((entry) => entry.id === 'align');
    assert.ok(align, `${menuId} has Align`);
    assert.equal(align.disabled, true, 'disabled with no selection');
    assert.deepEqual(
      align.submenu.filter((entry) => entry.id).map((entry) => entry.id),
      [
        'align-center',
        'align-horizontal-min', 'align-horizontal-center',
        'align-horizontal-max',
        'align-vertical-min', 'align-vertical-center',
        'align-vertical-max',
        'distribute-horizontal', 'distribute-vertical',
      ],
    );
  }
  store.setView('top');
  store.selectNodes([a, b, moving]);
  menus = buildMenus(menuStateFromStore(store));
  const align = menus.find((m) => m.id === 'edit').items
    .find((entry) => entry.id === 'align');
  assert.equal(align.disabled, false);
});

// Distribute Horizontally / Vertically (v1.44.0): bbox centres
// evenly spaced along the screen axis, outermost items unmoved.

const distributeSetup = () => {
  const store = new Store();
  store.scene = createScene();
  const ids = [
    addBox(store.scene, { name: 'A', position: [0, 0, 0] }),
    addBox(store.scene, { name: 'B', position: [1, 7, 3] }),
    addBox(store.scene, { name: 'C', position: [4, 8, 4] }),
    addBox(store.scene, { name: 'D', position: [9, 9, 5] }),
  ];
  return { store, ids };
};

test('distribute: horizontal centres exact, outermost unchanged', () => {
  const { store, ids } = distributeSetup();
  const outermostBefore = [ids[0], ids[3]]
    .map((id) => worldPosition(store.scene, id));
  store.setView('front'); // horizontal = X
  store.selectNodes(ids);
  const history = store.undoStack.length;
  const plan = store.distributeSelectedInView('horizontal');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.moves.map((move) => move.to), [0, 3, 6, 9]);
  assert.deepEqual(plan.moves[0].delta, [0, 0, 0]);
  assert.deepEqual(plan.moves[3].delta, [0, 0, 0]);
  assert.deepEqual(
    ids.map((id) => worldPosition(store.scene, id)),
    [[0, 0, 0], [3, 7, 3], [6, 8, 4], [9, 9, 5]],
    'only X moved; other axis and depth untouched',
  );
  assert.deepEqual(
    [ids[0], ids[3]].map((id) => worldPosition(store.scene, id)),
    outermostBefore,
  );
  assert.equal(store.undoStack.length, history + 1, 'one undo step');
  store.undo();
  assert.deepEqual(worldPosition(store.scene, ids[1]), [1, 7, 3]);
});

test('distribute: vertical in Top view is screen axis (-Z up)', () => {
  const { store, ids } = distributeSetup();
  store.setView('top'); // vertical screen = -Z
  store.selectNodes(ids);
  const plan = store.distributeSelectedInView('vertical');
  assert.equal(plan.ok, true);
  // Screen centres -z: A 0, B -3, C -4, D -5; sorted ascending
  // D, C, B, A with outermost D/A staying; B -> -5/3 screen
  // (z 5/3), C -> -10/3 screen (z 10/3).
  assert.deepEqual(plan.moves.map((move) => move.id), [...ids].reverse());
  const zs = ids.map((id) => worldPosition(store.scene, id)[2]);
  assert.equal(zs[0], 0);
  assert.ok(Math.abs(zs[1] - 5 / 3) < 1e-9);
  assert.ok(Math.abs(zs[2] - 10 / 3) < 1e-9);
  assert.equal(zs[3], 5);
  assert.deepEqual(
    ids.map((id) => worldPosition(store.scene, id)[0]),
    [0, 1, 4, 9],
    'horizontal axis untouched',
  );
});

test('distribute: selection order does not matter, sort is by centre', () => {
  const { store, ids } = distributeSetup();
  store.setView('front');
  store.selectNodes([ids[2], ids[0], ids[3], ids[1]]);
  const plan = store.distributeSelectedInView('horizontal');
  assert.deepEqual(plan.moves.map((move) => move.id), ids);
  assert.deepEqual(
    ids.map((id) => worldPosition(store.scene, id)[0]),
    [0, 3, 6, 9],
  );
});

test('distribute: centre spacing, not equal gaps (different sizes)', () => {
  const store = new Store();
  store.scene = createScene();
  const a = addBox(store.scene, { name: 'A', position: [0, 0, 0] });
  const wide = addBox(store.scene, { name: 'Wide', position: [2, 0, 0] });
  store.scene.nodes[wide].mesh.vertices.forEach((vertex) => {
    vertex[0] *= 3; // 6m wide, centre still x=2
  });
  const c = addBox(store.scene, { name: 'C', position: [10, 0, 0] });
  store.setView('front');
  store.selectNodes([a, wide, c]);
  const plan = store.distributeSelectedInView('horizontal');
  assert.equal(plan.ok, true);
  assert.equal(worldPosition(store.scene, wide)[0], 5, 'centre midway');
  assert.equal(worldPosition(store.scene, a)[0], 0);
  assert.equal(worldPosition(store.scene, c)[0], 10);
});

test('distribute: groups and reference planes take part', () => {
  const { store, ids } = distributeSetup();
  const group = groupNodes(store.scene, [ids[1], ids[2]]);
  const plane = addReference(store.scene, {
    name: 'Ref plane', aspect: 1, width: 2, position: [20, 0, 0],
  });
  store.setView('front');
  store.selectNodes([ids[0], group, plane]);
  const plan = store.distributeSelectedInView('horizontal');
  assert.equal(plan.ok, true);
  // Group bbox x [0,5] centre 2.5 -> midway 10; outermost stay.
  assert.equal(centre(nodeBoundsWorld(store.scene, group))[0], 10);
  assert.equal(worldPosition(store.scene, ids[0])[0], 0);
  assert.equal(centre(nodeBoundsWorld(store.scene, plane))[0], 20);
});

test('distribute: parent-adjusted interior item in rotated group', () => {
  const { store, ids } = distributeSetup();
  const mate = addBox(store.scene, { name: 'Mate', position: [1, 20, 3] });
  const group = groupNodes(store.scene, [ids[1], mate]);
  store.scene.nodes[group].rotationDeg = [0, 90, 0];
  store.setView('front');
  store.selectNodes([ids[0], ids[1], ids[3]]);
  const before = worldPosition(store.scene, ids[1]);
  const plan = store.distributeSelectedInView('horizontal');
  assert.equal(plan.ok, true);
  const after = worldPosition(store.scene, ids[1]);
  assert.ok(Math.abs(after[0] - 4.5) < 1e-9, 'centre midway 0..9');
  assert.ok(Math.abs(after[1] - before[1]) < 1e-9, 'other axis kept');
  assert.ok(Math.abs(after[2] - before[2]) < 1e-9, 'depth kept');
});

test('distribute: refusals — perspective, <3, elements, ancestor', () => {
  const { store, ids } = distributeSetup();
  store.setView('perspective');
  store.selectNodes(ids);
  let history = store.undoStack.length;
  assert.equal(store.distributeSelectedInView('horizontal').ok, false);
  assert.match(store.status, /orthographic/);
  assert.equal(store.undoStack.length, history);

  store.setView('front');
  store.selectNodes(ids.slice(0, 2));
  history = store.undoStack.length;
  assert.equal(store.distributeSelectedInView('horizontal').ok, false);
  assert.match(store.status, /at least three/);
  assert.equal(store.undoStack.length, history);
  assert.equal(store.canDistributeSelected(), false);
  store.selectNodes(ids.slice(0, 3));
  assert.equal(store.canDistributeSelected(), true);

  store.selectElements([
    { kind: 'face', nodeId: ids[0], index: 0 },
    { kind: 'face', nodeId: ids[1], index: 0 },
    { kind: 'face', nodeId: ids[2], index: 0 },
  ]);
  assert.equal(store.distributeSelectedInView('vertical').ok, false);
  assert.match(store.status, /whole objects/);

  const group = groupNodes(store.scene, [ids[0], ids[1]]);
  const plan = planDistributeInView(
    store.scene, [group, ids[0], ids[3]], 'front', 'horizontal',
  );
  assert.equal(plan.ok, false);
  assert.match(plan.reason, /contains/);
});

test('distribute: locked interior reference refuses, locked end is fine', () => {
  const store = new Store();
  store.scene = createScene();
  const a = addBox(store.scene, { name: 'A', position: [0, 0, 0] });
  const plane = addReference(store.scene, {
    name: 'Ref plane', aspect: 1, width: 2, position: [2, 0, 0],
  });
  const c = addBox(store.scene, { name: 'C', position: [10, 0, 0] });
  store.scene.nodes[plane].locked = true;
  store.setView('front');
  store.selectNodes([a, plane, c]);
  const history = store.undoStack.length;
  assert.equal(store.distributeSelectedInView('horizontal').ok, false);
  assert.match(store.status, /locked/);
  assert.equal(store.undoStack.length, history);

  // Same locked plane as an outermost item: it never moves.
  store.scene.nodes[plane].position = [20, 0, 0];
  const plan = store.distributeSelectedInView('horizontal');
  assert.equal(plan.ok, true);
  assert.equal(centre(nodeBoundsWorld(store.scene, plane))[0], 20);
  assert.equal(worldPosition(store.scene, c)[0], 10);
});

test('distribute: already even is a no-op with no history', () => {
  const store = new Store();
  store.scene = createScene();
  const ids = [0, 5, 10].map((x, index) => addBox(store.scene, {
    name: `Box ${index}`, position: [x, 0, 0],
  }));
  store.setView('front');
  store.selectNodes(ids);
  const history = store.undoStack.length;
  const plan = store.distributeSelectedInView('horizontal');
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, false);
  assert.match(store.status, /already evenly spaced/);
  assert.equal(store.undoStack.length, history);
});

test('distribute: menus enable only with 3+ selected', () => {
  const { store, ids } = distributeSetup();
  const distributeItems = () => buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'edit').items
    .find((entry) => entry.id === 'align').submenu
    .filter((entry) => entry.id?.startsWith('distribute'));
  store.selectNodes(ids.slice(0, 2));
  assert.deepEqual(
    distributeItems().map((entry) => [entry.id, entry.disabled]),
    [['distribute-horizontal', true], ['distribute-vertical', true]],
  );
  store.selectNodes(ids.slice(0, 3));
  assert.deepEqual(
    distributeItems().map((entry) => entry.disabled),
    [false, false],
  );
});
