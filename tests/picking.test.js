// Occlusion-aware picking + click cycling (v1.8.0): pure helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ClickCycle, hoverHitForPick, isGroupDrillModifier, isVisibleDepth,
  occlusionPicking, orderPickCandidates, pickTargetNodeId,
  visibleFaceHits,
} from '../src/view/picking.js';

test('occlusionPicking: solids/rendered occlude, wireframe sees through', () => {
  assert.equal(occlusionPicking('solids'), true);
  assert.equal(occlusionPicking('rendered'), true);
  assert.equal(occlusionPicking('wireframe'), false);
});

test('isVisibleDepth: own surface visible, behind a surface occluded', () => {
  assert.equal(isVisibleDepth(10, null), true); // nothing in front
  assert.equal(isVisibleDepth(10, 10), true); // candidate's own surface
  assert.equal(isVisibleDepth(10, 12), true); // surface behind candidate
  assert.equal(isVisibleDepth(12, 10), false); // occluded by 2m
  // Epsilon absorbs float noise, not real occlusion.
  assert.equal(isVisibleDepth(10.001, 10), true);
  assert.equal(isVisibleDepth(10.1, 10), false);
});

test('visibleFaceHits: wireframe keeps the whole stack, nearest first', () => {
  const hits = [
    { key: 'face:a:1', distance: 12 }, // back face
    { key: 'face:a:0', distance: 10 }, // front face
    { key: 'face:a:0', distance: 10.2 }, // second triangle, same face
    { key: 'face:b:0', distance: 14 }, // box behind
  ];
  assert.deepEqual(
    visibleFaceHits(hits, 'wireframe').map((h) => h.key),
    ['face:a:0', 'face:a:1', 'face:b:0'],
  );
});

test('visibleFaceHits: solids/rendered keep only the visible surface', () => {
  const hits = [
    { key: 'face:a:0', distance: 10 },
    { key: 'face:a:1', distance: 12 },
    { key: 'face:b:0', distance: 14 },
  ];
  for (const mode of ['solids', 'rendered']) {
    assert.deepEqual(
      visibleFaceHits(hits, mode).map((h) => h.key),
      ['face:a:0'],
    );
  }
});

test('visibleFaceHits: ghost mask faces stay visible through the target', () => {
  const hits = [
    { key: 'face:target:0', distance: 10 },
    { key: 'face:mask:0', distance: 11, ghost: true },
    { key: 'face:target:1', distance: 12 },
  ];
  assert.deepEqual(
    visibleFaceHits(hits, 'solids').map((h) => h.key),
    ['face:target:0', 'face:mask:0'],
  );
  // Ghost in front: target surface behind it is still visible
  // through the translucent ghost.
  const ghostFirst = [
    { key: 'face:mask:0', distance: 9, ghost: true },
    { key: 'face:target:0', distance: 10 },
    { key: 'face:target:1', distance: 12 },
  ];
  assert.deepEqual(
    visibleFaceHits(ghostFirst, 'solids').map((h) => h.key),
    ['face:mask:0', 'face:target:0'],
  );
});

test('orderPickCandidates: screen distance, coincident ties by depth', () => {
  const front = { id: 'front', dist: 5, camDist: 10 };
  const back = { id: 'back', dist: 5, camDist: 12 };
  const nearerCursor = { id: 'near', dist: 0, camDist: 20 };
  const farCursor = { id: 'far', dist: 9, camDist: 5 };
  assert.deepEqual(
    orderPickCandidates([back, farCursor, front, nearerCursor]).map((c) => c.id),
    ['near', 'front', 'back', 'far'],
  );
});

test('ClickCycle: repeat clicks walk the stack and wrap', () => {
  const cycle = new ClickCycle();
  const click = { x: 100, y: 50, mode: 'face', renderMode: 'wireframe', keys: ['f0', 'f1', 'b0'] };
  assert.equal(cycle.nextIndex(click), 0); // nearest first
  cycle.record({ ...click, index: 0 });
  assert.equal(cycle.nextIndex(click), 1); // face behind
  cycle.record({ ...click, index: 1 });
  assert.equal(cycle.nextIndex(click), 2);
  cycle.record({ ...click, index: 2 });
  assert.equal(cycle.nextIndex(click), 0); // wraps
});

test('ClickCycle: resets on move, mode/render change, different stack', () => {
  const cycle = new ClickCycle();
  const click = { x: 100, y: 50, mode: 'face', renderMode: 'wireframe', keys: ['f0', 'f1'] };
  cycle.record({ ...click, index: 0 });
  // Small jitter still cycles.
  assert.equal(cycle.nextIndex({ ...click, x: 103, y: 52 }), 1);
  // Different spot / mode / render mode / stack: back to nearest.
  assert.equal(cycle.nextIndex({ ...click, x: 130 }), 0);
  assert.equal(cycle.nextIndex({ ...click, mode: 'edge' }), 0);
  assert.equal(cycle.nextIndex({ ...click, renderMode: 'solids' }), 0);
  assert.equal(cycle.nextIndex({ ...click, keys: ['f0', 'x9'] }), 0);
  // Mouse wandering off ends the cycle entirely.
  cycle.invalidateIfMoved(103, 52);
  assert.equal(cycle.nextIndex(click), 1);
  cycle.invalidateIfMoved(200, 50);
  assert.equal(cycle.nextIndex(click), 0);
  // Single-candidate stacks never cycle.
  cycle.record({ ...click, keys: ['f0'], index: 0 });
  assert.equal(cycle.nextIndex({ ...click, keys: ['f0'] }), 0);
  cycle.reset();
  assert.equal(cycle.nextIndex(click), 0);
});

test('mergeHoverCandidate: hovered edge heads an empty click stack', async () => {
  const { mergeHoverCandidate } = await import('../src/view/picking.js');
  const edge = { kind: 'edge', nodeId: 'a', a: 3, b: 12 };
  const hover = { candidate: edge, key: 'edge:a:3:12', x: 100, y: 50, mode: 'edge' };
  // Fresh recomputation missed the hovered edge: click selects it,
  // not the object body behind the fallback.
  assert.deepEqual(
    mergeHoverCandidate([], hover, { x: 102, y: 51, mode: 'edge' }),
    [{ ...edge, key: 'edge:a:3:12' }],
  );
  // Present in the fresh stack: order stands (click cycling).
  const stack = [
    { kind: 'edge', nodeId: 'a', a: 3, b: 12, key: 'edge:a:3:12' },
    { kind: 'edge', nodeId: 'a', a: 0, b: 1, key: 'edge:a:0:1' },
  ];
  assert.equal(
    mergeHoverCandidate(stack, hover, { x: 100, y: 50, mode: 'edge' }),
    stack,
  );
  // Stale hover (moved away / other mode) never injects.
  assert.deepEqual(
    mergeHoverCandidate([], hover, { x: 200, y: 50, mode: 'edge' }),
    [],
  );
  assert.deepEqual(
    mergeHoverCandidate([], hover, { x: 100, y: 50, mode: 'face' }),
    [],
  );
  assert.deepEqual(
    mergeHoverCandidate([], null, { x: 100, y: 50, mode: 'edge' }),
    [],
  );
});

test('group drill: Ctrl/Cmd modifier, Shift alone is not drill', () => {
  assert.equal(isGroupDrillModifier({ ctrlKey: true }), true);
  assert.equal(isGroupDrillModifier({ metaKey: true }), true);
  assert.equal(isGroupDrillModifier({ ctrlKey: true, shiftKey: true }), true);
  assert.equal(isGroupDrillModifier({ shiftKey: true }), false);
  assert.equal(isGroupDrillModifier({}), false);
  assert.equal(isGroupDrillModifier(null), false);
});

test('group drill: target is the item itself, else top-level group', () => {
  // Nested groups: hit object 'box' inside inner group inside
  // outer group; rootId is the outer group.
  const hit = { kind: 'object', nodeId: 'box' };
  assert.equal(pickTargetNodeId(hit, { rootId: 'outer' }), 'outer');
  assert.equal(pickTargetNodeId(hit, { drill: true, rootId: 'outer' }), 'box');
  // Ungrouped item: drill and plain agree.
  assert.equal(pickTargetNodeId(hit, { rootId: 'box' }), 'box');
  assert.equal(pickTargetNodeId(hit, { drill: true, rootId: 'box' }), 'box');
  assert.equal(pickTargetNodeId(hit), 'box');
  assert.equal(pickTargetNodeId(null, { drill: true }), null);
});

test('group drill: hover previews group plain, drilled item with Ctrl', () => {
  const hit = { kind: 'object', nodeId: 'box', point: [0, 0, 0] };
  const plain = hoverHitForPick(hit, { rootId: 'outer' });
  assert.equal(plain.nodeId, 'outer');
  assert.equal(plain.groupHover, true);
  assert.equal(plain.drilled, false);
  const drilled = hoverHitForPick(hit, { drill: true, rootId: 'outer' });
  assert.equal(drilled.nodeId, 'box');
  assert.equal(drilled.groupHover, false);
  assert.equal(drilled.drilled, true);
  // Ungrouped: no group preview either way.
  assert.equal(hoverHitForPick(hit, { rootId: 'box' }).groupHover, false);
  assert.equal(
    hoverHitForPick(hit, { drill: true, rootId: 'box' }).drilled, false,
  );
  // Element hits already name the drilled element; pass through.
  for (const kind of ['vertex', 'edge', 'face']) {
    const el = { kind, nodeId: 'box', index: 2 };
    const hover = hoverHitForPick(el, { drill: true, rootId: 'outer' });
    assert.equal(hover.nodeId, 'box');
    assert.equal(hover.index, 2);
    assert.equal(hover.groupHover, false);
  }
  assert.equal(hoverHitForPick(null, { drill: true }), null);
});

test('group drill wiring: controller/view/status hint', async () => {
  const { readFileSync } = await import('node:fs');
  const controller = readFileSync(
    new URL('../src/app/controller.js', import.meta.url), 'utf8',
  );
  // Drill target + additive form + marquee/body-click paths.
  assert.match(controller, /pickTargetNodeId\(hit, \{/);
  assert.match(controller, /pickTargetNodeId\(drag\.hit, \{/);
  assert.match(controller, /drag\.drill/);
  assert.match(controller, /allObjects: isGroupDrillModifier\(event\)/);
  assert.match(controller, /refreshDrillHover/);
  const view = readFileSync(
    new URL('../src/view/three-view.js', import.meta.url), 'utf8',
  );
  assert.match(view, /allObjects = false/);
  assert.match(view, /descendantsOf\(scene, node\.id\)/);
});
