// Grid rebuild decision: panning must reuse the cached grid until
// the view leaves the covered rect (the jumpy-pan fix).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRID_EXTENT_SCALE, gridViewState, needsGridRebuild,
} from '../src/view/grid-coverage.js';

const DEFS = {
  front: { u: [1, 0, 0], v: [0, 1, 0] },
  right: { u: [0, 0, -1], v: [0, 1, 0] },
  top: { u: [1, 0, 0], v: [0, 0, -1] },
};
const state = (over = {}) => gridViewState({
  view: 'front',
  def: DEFS.front,
  center: [0, 1, 0],
  frustumHeight: 9,
  aspect: 1,
  cell: 1,
  ...over,
});

test('gridViewState projects center onto view axes', () => {
  const front = state();
  assert.equal(front.centerU, 0);
  assert.equal(front.centerV, 1);
  assert.equal(front.halfH, 4.5);
  assert.equal(front.halfW, 4.5);
  const right = state({ view: 'right', def: DEFS.right, center: [2, 3, 4] });
  assert.equal(right.centerU, -4); // u = -Z
  assert.equal(right.centerV, 3);
  const top = state({ view: 'top', def: DEFS.top, center: [2, 3, 4], aspect: 2 });
  assert.equal(top.centerU, 2);
  assert.equal(top.centerV, -4); // v = -Z
  assert.equal(top.halfW, 9);
  // Vector3-shaped center works too.
  assert.equal(state({ center: { x: 5, y: 6, z: 7 } }).centerU, 5);
});

test('no rebuild for pans inside the covered rect', () => {
  const prev = state();
  assert.equal(needsGridRebuild(prev, state()), false);
  // Pan up to (extentScale - 1) half-frustums: still covered.
  const maxPan = (GRID_EXTENT_SCALE - 1) * prev.halfW;
  assert.equal(needsGridRebuild(prev, state({ center: [maxPan, 1, 0] })), false);
  assert.equal(needsGridRebuild(prev, state({ center: [-maxPan, 1 + maxPan, 0] })), false);
  // Depth-axis movement does not affect the grid plane coverage.
  assert.equal(needsGridRebuild(prev, state({ center: [0, 1, 100] })), false);
});

test('rebuild when the view leaves the covered rect', () => {
  const prev = state();
  const beyond = GRID_EXTENT_SCALE * prev.halfW;
  assert.equal(needsGridRebuild(prev, state({ center: [beyond, 1, 0] })), true);
  assert.equal(needsGridRebuild(prev, state({ center: [0, 1 - beyond, 0] })), true);
  // A wider aspect (pane resize) can poke out sideways.
  assert.equal(needsGridRebuild(prev, state({ aspect: 3 })), true);
  assert.equal(needsGridRebuild(prev, state({ aspect: 1.5 })), false);
});

test('rebuild on view/cell change and deep zoom-in, not small zoom', () => {
  const prev = state();
  assert.equal(needsGridRebuild(null, prev), true);
  assert.equal(needsGridRebuild(prev, state({ view: 'right', def: DEFS.right })), true);
  assert.equal(needsGridRebuild(prev, state({ cell: 0.5 })), true);
  assert.equal(needsGridRebuild(prev, state({ cell: 0 })), true);
  // Zoom in a little: covered, step still fine.
  assert.equal(needsGridRebuild(prev, state({ frustumHeight: 6 })), false);
  // Zoom in past the extent scale: step would be too coarse.
  assert.equal(
    needsGridRebuild(prev, state({ frustumHeight: 9 / GRID_EXTENT_SCALE - 0.1 })),
    true,
  );
  // Zoom out within coverage, then beyond it.
  assert.equal(needsGridRebuild(prev, state({ frustumHeight: 12 })), false);
  assert.equal(needsGridRebuild(prev, state({ frustumHeight: 19 })), true);
});
