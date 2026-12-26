// Align / Center in the current orthographic view.
//
// The active (last-selected) node is the only thing that moves;
// every other selected node is a stationary reference and their
// combined world bounding box is the target. Alignment happens
// only on the two world axes spanning the view plane — the depth
// axis is never touched.
//
// Edges are screen edges, matching src/view/cameras.js VIEW_DEFS:
// each view axis carries the sign of screen-right / screen-up in
// world coordinates, so "Align Left" in the Right view (screen
// right = -Z) aligns the maximum-Z edges, and "Align Top" in the
// Top view (screen up = -Z) aligns the minimum-Z edges. That is
// what the user sees, which is the point of aligning in a view.

import {
  descendantsOf, nodeBoundsWorld, normalizeNodeSelection,
  selectionBoundsWorld, translateNodeWorld,
} from './scene-model.js';

// view -> [horizontal, vertical], each { axis, sign } where sign
// maps a world coordinate to a screen coordinate (screen = sign *
// world), so screen-min is the left/bottom edge on screen.
export const ALIGN_VIEW_AXES = {
  front: [{ axis: 0, sign: 1 }, { axis: 1, sign: 1 }],
  right: [{ axis: 2, sign: -1 }, { axis: 1, sign: 1 }],
  rear: [{ axis: 0, sign: -1 }, { axis: 1, sign: 1 }],
  left: [{ axis: 2, sign: 1 }, { axis: 1, sign: 1 }],
  top: [{ axis: 0, sign: 1 }, { axis: 2, sign: -1 }],
};

export const ALIGNMENTS = [
  'center',
  'horizontal-min', 'horizontal-center', 'horizontal-max',
  'vertical-min', 'vertical-center', 'vertical-max',
];

const EPSILON = 1e-9;

// Screen-space [min, center, max] of a world bounds box along one
// signed view axis.
const screenEdges = (bounds, { axis, sign }) => {
  const a = sign * bounds.min[axis];
  const b = sign * bounds.max[axis];
  const min = Math.min(a, b);
  const max = Math.max(a, b);
  return { min, center: (min + max) / 2, max };
};

// Plan an alignment without mutating the scene. `selectedIds` is
// the selection (any order); `activeId` names the moving node and
// defaults to the last selected id. Returns either
// { ok:false, reason } or { ok:true, changed, activeId,
// referenceIds, view, alignment, delta, movingBounds,
// referenceBounds } where delta is the world-space move for the
// active node (depth component always 0).
export const planAlignInView = (
  scene, selectedIds, view, alignment = 'center', activeId = null,
) => {
  if (!ALIGN_VIEW_AXES[view]) {
    return {
      ok: false,
      reason: 'Align needs an orthographic view — switch the active '
        + 'pane to Front, Right, Rear, Left or Top',
    };
  }
  if (!ALIGNMENTS.includes(alignment)) {
    return { ok: false, reason: `unknown alignment "${alignment}"` };
  }
  const ids = normalizeNodeSelection(scene, selectedIds);
  if (ids.length < 2) {
    return {
      ok: false,
      reason: 'select the reference object(s) first, then '
        + 'Shift-select the object to move last',
    };
  }
  const movingId = activeId && ids.includes(activeId)
    ? activeId
    : ids[ids.length - 1];
  const referenceIds = ids.filter((id) => id !== movingId);
  const moving = scene.nodes[movingId];
  if (moving.kind === 'reference' && moving.locked) {
    return {
      ok: false,
      reason: `${moving.name} is locked — unlock it to align it`,
    };
  }
  // Moving a node that contains a reference (or sits inside one)
  // would move the reference frame itself; the selection
  // normalizer normally prevents this, but a hand-built selection
  // can still ask for it.
  const movingSubtree = new Set([movingId, ...descendantsOf(scene, movingId)]);
  const overlap = referenceIds.find((id) => movingSubtree.has(id)
    || descendantsOf(scene, id).includes(movingId));
  if (overlap) {
    return {
      ok: false,
      reason: `${moving.name} and ${scene.nodes[overlap].name} overlap `
        + '(one contains the other) — align separate objects',
    };
  }
  const movingBounds = nodeBoundsWorld(scene, movingId);
  const referenceBounds = selectionBoundsWorld(
    scene, { nodes: referenceIds, elements: [] },
  );
  if (!movingBounds || !referenceBounds) {
    return { ok: false, reason: 'nothing with bounds to align' };
  }

  const [horizontal, vertical] = ALIGN_VIEW_AXES[view];
  const wanted = alignment === 'center'
    ? [['horizontal', horizontal, 'center'], ['vertical', vertical, 'center']]
    : [[
      alignment.split('-')[0],
      alignment.startsWith('horizontal') ? horizontal : vertical,
      alignment.split('-')[1],
    ]];
  const delta = [0, 0, 0];
  for (const [, viewAxis, edge] of wanted) {
    const movingEdges = screenEdges(movingBounds, viewAxis);
    const referenceEdges = screenEdges(referenceBounds, viewAxis);
    // Screen-space shift, converted back to a world-axis delta.
    delta[viewAxis.axis] = viewAxis.sign
      * (referenceEdges[edge] - movingEdges[edge]);
  }
  const changed = delta.some((component) => Math.abs(component) > EPSILON);
  return {
    ok: true,
    changed,
    activeId: movingId,
    referenceIds,
    view,
    alignment,
    delta: changed ? delta : [0, 0, 0],
    movingBounds,
    referenceBounds,
  };
};

// Apply a plan: translate only the active node by the planned
// world delta (parent-adjusted by translateNodeWorld, so a node
// inside a rotated group still lands exactly). References are
// never touched.
export const applyAlignInView = (scene, plan) => {
  if (!plan?.ok || !plan.changed) return false;
  translateNodeWorld(scene, plan.activeId, plan.delta);
  return true;
};
