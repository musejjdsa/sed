// Align / Center in View (v1.42.0, edge semantics v1.44.1):
// Center items move the active (last-selected) node to the
// stationary references' combined bbox; Align Left/Right/
// Bottom/Top move almost every selected item to the extreme
// item's screen edge, which stays. View-plane axes only.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import {
  addBox, addReference, createScene, groupNodes, nodeBoundsWorld,
  worldPosition,
} from '../src/model/scene-model.js';
import {
  applyAlignInView, applyDistributeInView,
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

test('align: edge alignment moves all but the extreme item', () => {
  // Front view: A x[-5,-3] y[0,2], B x[3,5] y[2,4],
  // Moving x[9,11] y[4,6].
  const cases = [
    // [alignment, extreme id key, expected positions]
    ['horizontal-min', 'a', [[-4, 1, -2], [-4, 3, 2], [-4, 5, 10]]],
    ['horizontal-max', 'moving', [[10, 1, -2], [10, 3, 2], [10, 5, 10]]],
    ['vertical-min', 'a', [[-4, 1, -2], [4, 1, 2], [10, 1, 10]]],
    ['vertical-max', 'moving', [[-4, 5, -2], [4, 5, 2], [10, 5, 10]]],
  ];
  for (const [alignment, extremeKey, expected] of cases) {
    const setupResult = setup();
    const { store } = setupResult;
    const ids = [setupResult.a, setupResult.b, setupResult.moving];
    const extremeId = setupResult[extremeKey];
    const extremeBefore = worldPosition(store.scene, extremeId);
    store.setView('front');
    store.selectNodes(ids);
    const history = store.undoStack.length;
    const plan = store.alignSelectedInView(alignment);
    assert.equal(plan.ok, true, alignment);
    assert.equal(plan.mode, 'edge', alignment);
    assert.deepEqual(plan.extremeIds, [extremeId], alignment);
    assert.deepEqual(
      plan.moves.find((move) => move.id === extremeId).delta,
      [0, 0, 0],
      `${alignment}: extreme carries zero delta`,
    );
    assert.deepEqual(
      ids.map((id) => worldPosition(store.scene, id)),
      expected,
      `${alignment}: all edges on the extreme edge, depth kept`,
    );
    assert.deepEqual(
      worldPosition(store.scene, extremeId), extremeBefore,
      `${alignment}: extreme item unmoved`,
    );
    assert.equal(store.undoStack.length, history + 1, 'one undo step');
    store.undo();
    assert.deepEqual(worldPosition(store.scene, setupResult.moving), [10, 5, 10]);
  }
});

test('align: edge alignment is screen edges (Right view left = max Z)', () => {
  const { store, a, b, moving } = setup();
  store.setView('right'); // screen right = -Z, up = +Y
  store.selectNodes([a, b, moving]);
  // Align Left on screen = maximum-Z edges; Moving's max Z (11)
  // is the extreme, so Moving stays and A/B move to max Z 11.
  const plan = store.alignSelectedInView('horizontal-min');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.extremeIds, [moving]);
  assert.deepEqual(
    [a, b, moving].map((id) => nodeBoundsWorld(store.scene, id).max[2]),
    [11, 11, 11],
  );
  assert.deepEqual(worldPosition(store.scene, moving), [10, 5, 10]);
  assert.deepEqual(
    [a, b].map((id) => worldPosition(store.scene, id)[0]),
    [-4, 4],
    'other view axis untouched',
  );
});

test('align: Top view vertical edges are screen top/bottom (-Z up)', () => {
  const { store, a, b, moving } = setup();
  store.setView('top');
  store.selectNodes([a, b, moving]);
  // Align Top on screen = minimum-Z edges; A's min Z (-3) is
  // the extreme, so A stays and B/Moving move to min Z -3.
  const plan = store.alignSelectedInView('vertical-max');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.extremeIds, [a]);
  assert.deepEqual(
    [a, b, moving].map((id) => nodeBoundsWorld(store.scene, id).min[2]),
    [-3, -3, -3],
  );
  assert.deepEqual(worldPosition(store.scene, a), [-4, 1, -2]);
  assert.deepEqual(
    [a, b, moving].map((id) => worldPosition(store.scene, id)[1]),
    [1, 3, 5],
    'depth (Y in Top view) untouched',
  );
});

test('align: edge ties at the extreme all stay; already aligned no-op', () => {
  const store = new Store();
  store.scene = createScene();
  const a = addBox(store.scene, { name: 'A', position: [0, 0, 0] });
  const b = addBox(store.scene, { name: 'B', position: [0, 5, 0] });
  const c = addBox(store.scene, { name: 'C', position: [6, 9, 0] });
  store.setView('front');
  store.selectNodes([a, b, c]);
  // A and B tie for leftmost (min X -1); both stay, C moves.
  let plan = store.alignSelectedInView('horizontal-min');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.extremeIds, [a, b]);
  assert.deepEqual(worldPosition(store.scene, a), [0, 0, 0]);
  assert.deepEqual(worldPosition(store.scene, b), [0, 5, 0]);
  assert.deepEqual(worldPosition(store.scene, c), [0, 9, 0]);
  const history = store.undoStack.length;
  plan = store.alignSelectedInView('horizontal-min');
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, false);
  assert.match(store.status, /already aligned to the leftmost edge/);
  assert.equal(store.undoStack.length, history, 'no history for no-op');
});

test('align: edge alignment with group + reference plane', () => {
  const { store, a, b } = setup();
  const group = groupNodes(store.scene, [a, b]); // bbox x [-5,5]
  const plane = addReference(store.scene, {
    name: 'Ref plane', aspect: 1, width: 2, position: [10, 2, 0],
  }); // bbox x [9,11]
  const lone = addBox(store.scene, { name: 'Lone', position: [20, 8, 0] });
  store.setView('front');
  store.selectNodes([group, plane, lone]);
  // Right-align: Lone's right edge (21) is extreme and stays;
  // group and plane move so their right edges land on 21.
  const plan = store.alignSelectedInView('horizontal-max');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.extremeIds, [lone]);
  assert.equal(nodeBoundsWorld(store.scene, group).max[0], 21);
  assert.equal(nodeBoundsWorld(store.scene, plane).max[0], 21);
  assert.deepEqual(worldPosition(store.scene, lone), [20, 8, 0]);
});

test('align: edge mover inside rotated group lands exact', () => {
  const { store, a, b, moving } = setup();
  const mate = addBox(store.scene, { name: 'Mate', position: [10, 15, 10] });
  const group = groupNodes(store.scene, [moving, mate]);
  store.scene.nodes[group].rotationDeg = [0, 90, 0];
  store.setView('front');
  store.selectNodes([a, moving]);
  const before = worldPosition(store.scene, moving);
  // Align Left: A's min X (-5) extreme; Moving's min X edge
  // must land on -5 with Y/Z kept.
  const plan = store.alignSelectedInView('horizontal-min');
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.extremeIds, [a]);
  const after = worldPosition(store.scene, moving);
  assert.ok(Math.abs(nodeBoundsWorld(store.scene, moving).min[0] + 5) < 1e-9);
  assert.ok(Math.abs(after[1] - before[1]) < 1e-9, 'other axis kept');
  assert.ok(Math.abs(after[2] - before[2]) < 1e-9, 'depth kept');
  assert.deepEqual(worldPosition(store.scene, a), [-4, 1, -2]);
});

test('align: edge refusals — ancestor, locked mover; locked extreme ok', () => {
  const { store, a, b, moving } = setup();
  const group = groupNodes(store.scene, [a, b]);
  const nested = planAlignInView(
    store.scene, [group, a, moving], 'front', 'horizontal-max',
  );
  assert.equal(nested.ok, false);
  assert.match(nested.reason, /contains/);

  const plane = addReference(store.scene, {
    name: 'Ref plane', aspect: 1, width: 2, position: [8, 2, 0],
  });
  store.scene.nodes[plane].locked = true;
  // Locked nodes are unselectable (v1.69), so the locked-mover
  // guard is exercised at plan level: Align Left, plane's min
  // X (7) is the extreme, Moving moves to it, plane stays.
  let plan = planAlignInView(
    store.scene, [moving, plane], 'front', 'horizontal-min', moving,
  );
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.extremeIds, [plane]);
  applyAlignInView(store.scene, plan);
  assert.equal(nodeBoundsWorld(store.scene, moving).min[0], 7);
  // Push Moving further right so Align Right would have to
  // move the locked plane: refused.
  store.scene.nodes[moving].position = [20, 5, 10];
  plan = planAlignInView(
    store.scene, [moving, plane], 'front', 'horizontal-max', moving,
  );
  assert.equal(plan.ok, false, 'locked plane would have to move');
  assert.match(plan.reason, /locked/);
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

test('align: reference plane can move; locked mover refuses', () => {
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
  // Unselectable while locked (v1.69); plan-level guard refuses
  // moving it.
  const refused = planAlignInView(
    store.scene, [a, plane], 'front', 'horizontal-min', plane,
  );
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /locked/);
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

  store.selectNodes([moving]);
  assert.equal(store.alignSelectedInView('horizontal-max').ok, false);
  assert.match(store.status, /at least two items/);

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
  // Unselectable while locked (v1.69); plan-level guard refuses
  // a locked interior item.
  const refused = planDistributeInView(
    store.scene, [a, plane, c], 'front', 'horizontal',
  );
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /locked/);

  // Same locked plane as an outermost item: it never moves.
  store.scene.nodes[plane].position = [20, 0, 0];
  const plan = planDistributeInView(
    store.scene, [a, plane, c], 'front', 'horizontal',
  );
  assert.equal(plan.ok, true);
  applyDistributeInView(store.scene, plan);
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
