// Align / Center / Distribute in the current orthographic view.
//
// Two alignment semantics share the submenu:
// - Center in View and Center Horizontally/Vertically: the
//   active (last-selected) node is the only thing that moves;
//   every other selected node is a stationary reference and
//   their combined world bounding box is the target.
// - Align Left/Right/Bottom/Top (edge alignment): almost every
//   selected item moves so all share the extreme item's screen
//   edge; the extreme item(s) — leftmost, rightmost, bottommost
//   or topmost — stay exactly where they are.
// Alignment happens only on the two world axes spanning the view
// plane — the depth axis is never touched.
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

const EDGE_ALIGNMENTS = new Set([
  'horizontal-min', 'horizontal-max',
  'vertical-min', 'vertical-max',
]);

export const isEdgeAlignment = (alignment) => EDGE_ALIGNMENTS.has(alignment);

// An ancestor plus its descendant would move the descendant twice
// (once with the ancestor, once on its own), so multi-item
// operations refuse before the normalizer silently drops the
// descendant. Returns a refusal plan or null.
const nestedSelectionRefusal = (scene, selectedIds, verb) => {
  const rawIds = [...new Set(selectedIds ?? [])]
    .filter((id) => scene.nodes[id]);
  for (const id of rawIds) {
    const subtree = new Set(descendantsOf(scene, id));
    const nested = rawIds.find((other) => other !== id && subtree.has(other));
    if (nested) {
      return {
        ok: false,
        reason: `${scene.nodes[id].name} contains `
          + `${scene.nodes[nested].name} — ${verb} separate items`,
      };
    }
  }
  return null;
};

// Plan an edge alignment (Left/Right/Bottom/Top): every selected
// item moves on the one screen axis so its matching bbox edge
// lands on the extreme item's edge; item(s) already at the
// extreme carry zero deltas and are never touched. There is no
// active/reference split. Returns { ok:false, reason } or
// { ok:true, changed, mode:'edge', view, alignment, moves,
// extremeIds, targetEdge } where moves follows selection order
// and each entry is { id, delta, extreme, from, to, bounds }
// with from/to the screen-axis edge before/after.
const planEdgeAlignInView = (scene, selectedIds, view, alignment) => {
  const nested = nestedSelectionRefusal(scene, selectedIds, 'align');
  if (nested) return nested;
  const ids = normalizeNodeSelection(scene, selectedIds);
  if (ids.length < 2) {
    return {
      ok: false,
      reason: 'select at least two items to align to the '
        + 'extreme item',
    };
  }
  const [horizontal, vertical] = ALIGN_VIEW_AXES[view];
  const viewAxis = alignment.startsWith('horizontal')
    ? horizontal : vertical;
  const edge = alignment.split('-')[1]; // 'min' | 'max' (screen)
  const items = ids.map((id) => {
    const bounds = nodeBoundsWorld(scene, id);
    return bounds
      ? { id, bounds, edge: screenEdges(bounds, viewAxis)[edge] }
      : null;
  });
  if (items.some((entry) => !entry)) {
    return { ok: false, reason: 'nothing with bounds to align' };
  }
  const targetEdge = edge === 'min'
    ? Math.min(...items.map((entry) => entry.edge))
    : Math.max(...items.map((entry) => entry.edge));
  const moves = items.map((entry) => {
    const extreme = Math.abs(entry.edge - targetEdge) <= EPSILON;
    const delta = [0, 0, 0];
    if (!extreme) {
      // Screen-space shift, converted back to a world-axis delta.
      delta[viewAxis.axis] = viewAxis.sign * (targetEdge - entry.edge);
    }
    return {
      id: entry.id,
      delta,
      extreme,
      from: entry.edge,
      to: targetEdge,
      bounds: entry.bounds,
    };
  });
  // A locked reference plane at the extreme never moves and is
  // fine; one that would have to move refuses the whole align.
  const locked = moves.find((move) => !move.extreme
    && scene.nodes[move.id].kind === 'reference'
    && scene.nodes[move.id].locked
    && move.delta.some((component) => Math.abs(component) > EPSILON));
  if (locked) {
    return {
      ok: false,
      reason: `${scene.nodes[locked.id].name} is locked — unlock `
        + 'it to align it',
    };
  }
  const changed = moves.some((move) => move.delta
    .some((component) => Math.abs(component) > EPSILON));
  return {
    ok: true,
    changed,
    mode: 'edge',
    view,
    alignment,
    moves: changed
      ? moves
      : moves.map((move) => ({ ...move, delta: [0, 0, 0] })),
    extremeIds: moves.filter((move) => move.extreme)
      .map((move) => move.id),
    targetEdge,
  };
};

// Plan an alignment without mutating the scene. Edge alignments
// (Left/Right/Bottom/Top) move almost every selected item to the
// extreme item's edge (see planEdgeAlignInView). Center
// alignments keep the active/reference split: `selectedIds` is
// the selection (any order); `activeId` names the moving node and
// defaults to the last selected id. Returns either
// { ok:false, reason } or { ok:true, changed, mode:'center',
// activeId, referenceIds, view, alignment, delta, movingBounds,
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
  if (isEdgeAlignment(alignment)) {
    return planEdgeAlignInView(scene, selectedIds, view, alignment);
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
    mode: 'center',
    activeId: movingId,
    referenceIds,
    view,
    alignment,
    delta: changed ? delta : [0, 0, 0],
    movingBounds,
    referenceBounds,
  };
};

// Apply a plan. Center plans translate only the active node by
// the planned world delta; references are never touched. Edge
// plans translate every non-extreme item; extreme items carry
// zero deltas and are never touched. All moves are
// parent-adjusted by translateNodeWorld, so an item inside a
// rotated group still lands exactly.
export const applyAlignInView = (scene, plan) => {
  if (!plan?.ok || !plan.changed) return false;
  if (plan.moves) {
    for (const move of plan.moves) {
      if (move.delta.some((component) => component !== 0)) {
        translateNodeWorld(scene, move.id, move.delta);
      }
    }
    return true;
  }
  translateNodeWorld(scene, plan.activeId, plan.delta);
  return true;
};

export const DISTRIBUTIONS = ['horizontal', 'vertical'];

// Plan a distribute without mutating the scene. Unlike align,
// every selected item takes part and there is no active/reference
// split: items sort by world-bbox centre along the chosen screen
// axis, the outermost two stay exactly where they are, and the
// interior items move (on that axis only) so bbox centres are
// evenly spaced — centre-to-centre spacing, the standard
// "distribute centres" rule, not equal edge-to-edge gaps (items
// of different sizes therefore keep different gaps). The other
// view axis and the depth axis are never touched.
// Returns { ok:false, reason } or { ok:true, changed, view,
// direction, moves } where moves is sorted along the screen axis
// and each entry is { id, delta, outermost, from, to } with
// from/to the screen-axis bbox centres before/after (outermost
// entries always carry a zero delta).
export const planDistributeInView = (
  scene, selectedIds, view, direction = 'horizontal',
) => {
  if (!ALIGN_VIEW_AXES[view]) {
    return {
      ok: false,
      reason: 'Distribute needs an orthographic view — switch the '
        + 'active pane to Front, Right, Rear, Left or Top',
    };
  }
  if (!DISTRIBUTIONS.includes(direction)) {
    return { ok: false, reason: `unknown distribution "${direction}"` };
  }
  const nested = nestedSelectionRefusal(scene, selectedIds, 'distribute');
  if (nested) return nested;
  const ids = normalizeNodeSelection(scene, selectedIds);
  if (ids.length < 3) {
    return {
      ok: false,
      reason: 'select at least three items to distribute between '
        + 'the outermost two',
    };
  }
  const viewAxis = ALIGN_VIEW_AXES[view][direction === 'horizontal' ? 0 : 1];
  const items = ids.map((id, order) => {
    const bounds = nodeBoundsWorld(scene, id);
    return bounds
      ? { id, order, bounds, center: screenEdges(bounds, viewAxis).center }
      : null;
  });
  if (items.some((entry) => !entry)) {
    return { ok: false, reason: 'nothing with bounds to distribute' };
  }
  // Screen-axis order; selection order breaks centre ties so the
  // result is deterministic.
  items.sort((a, b) => (a.center - b.center) || (a.order - b.order));
  const first = items[0].center;
  const last = items[items.length - 1].center;
  const moves = items.map((entry, index) => {
    const outermost = index === 0 || index === items.length - 1;
    const target = outermost
      ? entry.center
      : first + ((last - first) * index) / (items.length - 1);
    const delta = [0, 0, 0];
    // Screen-space shift, converted back to a world-axis delta.
    if (!outermost) {
      delta[viewAxis.axis] = viewAxis.sign * (target - entry.center);
    }
    return {
      id: entry.id,
      delta,
      outermost,
      from: entry.center,
      to: target,
      bounds: entry.bounds,
    };
  });
  // A locked reference plane can sit at an end (it never moves)
  // but refuses as an interior item that would have to move.
  const locked = moves.find((move) => !move.outermost
    && scene.nodes[move.id].kind === 'reference'
    && scene.nodes[move.id].locked
    && move.delta.some((component) => Math.abs(component) > EPSILON));
  if (locked) {
    return {
      ok: false,
      reason: `${scene.nodes[locked.id].name} is locked — unlock `
        + 'it to distribute it',
    };
  }
  const changed = moves.some((move) => move.delta
    .some((component) => Math.abs(component) > EPSILON));
  return {
    ok: true,
    changed,
    view,
    direction,
    moves: changed
      ? moves
      : moves.map((move) => ({ ...move, delta: [0, 0, 0] })),
  };
};

// Apply a distribute plan: translate each interior item by its
// planned world delta (parent-adjusted by translateNodeWorld, so
// an item inside a rotated group still lands exactly). The
// outermost items carry zero deltas and are never touched.
export const applyDistributeInView = (scene, plan) => {
  if (!plan?.ok || !plan.changed) return false;
  for (const move of plan.moves) {
    if (move.delta.some((component) => component !== 0)) {
      translateNodeWorld(scene, move.id, move.delta);
    }
  }
  return true;
};
