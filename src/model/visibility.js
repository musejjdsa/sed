// Tri-state node visibility (outliner eye): every object, group
// and reference plane carries its own `visibility` — 'on' (normal
// render + viewport picking), 'ghost' (faint outline, viewport
// clicks pass through) or 'off' (not rendered, not pickable).
// The eye cycles on -> ghost -> off -> on.
//
// Effective visibility combines a node's own state with every
// ancestor group's, most restrictive wins (off > ghost > on):
// an Off group hides its whole subtree, a Ghost group ghosts
// descendants that are On, and a child set Off stays Off under
// either. The child's own state is never rewritten by the group,
// so un-ghosting the group restores exactly what was there.
//
// `visible` is kept as a synced boolean mirror (visible !==
// 'off') for legacy readers/imports: old scenes stored only the
// boolean (reference planes), and it migrates to on/off here.

export const VISIBILITY_STATES = Object.freeze(['on', 'ghost', 'off']);

export const VISIBILITY_LABELS = Object.freeze({
  on: 'On',
  ghost: 'Ghost',
  off: 'Off',
});

const RANK = { on: 0, ghost: 1, off: 2 };

export const isVisibilityState = (value) => VISIBILITY_STATES.includes(value);

// Canonical state from a stored value + legacy boolean. A valid
// tri-state wins when the boolean agrees with it (ghost/on are
// visible:true, off is visible:false); a contradicting boolean
// is a legacy toggle and wins (visible:false -> 'off',
// visible:true on an 'off' node -> 'on'). Absent/junk -> 'on'.
export const normalizeVisibility = (value, visible) => {
  if (visible === false) return 'off';
  if (isVisibilityState(value)) {
    return value === 'off' && visible === true ? 'on' : value;
  }
  return 'on';
};

// Normalize a node's fields in place and return the state.
export const normalizeNodeVisibility = (node) => {
  if (!node || typeof node !== 'object') return 'on';
  node.visibility = normalizeVisibility(node.visibility, node.visible);
  node.visible = node.visibility !== 'off';
  return node.visibility;
};

export const setNodeVisibility = (node, state) => {
  if (!node || typeof node !== 'object') return 'on';
  // Explicit set wins outright (normalizing against the old
  // boolean would undo an Off set on a visible node).
  node.visibility = isVisibilityState(state) ? state : 'on';
  node.visible = node.visibility !== 'off';
  return node.visibility;
};

export const nextVisibility = (state) => (
  VISIBILITY_STATES[
    (VISIBILITY_STATES.indexOf(normalizeVisibility(state)) + 1)
      % VISIBILITY_STATES.length
  ]
);

// Most restrictive of two states.
export const combineVisibility = (a, b) => (
  RANK[normalizeVisibility(a)] >= RANK[normalizeVisibility(b)]
    ? normalizeVisibility(a)
    : normalizeVisibility(b)
);

// Own state of a node (normalized on read, so hand-edited or
// legacy nodes answer correctly even before normalize runs).
export const nodeVisibility = (node) => (
  node ? normalizeVisibility(node.visibility, node.visible) : 'off'
);

// Effective state: own state combined with every ancestor
// group's, most restrictive wins. Cycle-safe for corrupt
// hierarchies (first parent claim wins, visited set stops loops).
export const effectiveVisibility = (scene, id) => {
  const nodes = scene?.nodes ?? {};
  if (!nodes[id]) return 'off';
  const parentOf = new Map();
  for (const node of Object.values(nodes)) {
    if (node?.kind !== 'group' || !Array.isArray(node.children)) continue;
    for (const child of node.children) {
      if (!parentOf.has(child)) parentOf.set(child, node.id);
    }
  }
  let result = nodeVisibility(nodes[id]);
  const seen = new Set([id]);
  let parent = parentOf.get(id);
  while (parent && nodes[parent] && !seen.has(parent)) {
    result = combineVisibility(result, nodeVisibility(nodes[parent]));
    if (result === 'off') break;
    seen.add(parent);
    parent = parentOf.get(parent);
  }
  return result;
};

// Viewport picking (clicks, marquee, element candidates) only
// ever sees fully-On nodes; Ghost and Off pass clicks through
// and never occlude. Outliner selection still reaches them.
export const isViewportPickableVisibility = (state) => state === 'on';
