// Pure outliner collapse state: which group rows hide their
// children in the Scene list. This is editor/layout state only —
// collapsing never changes the scene, selection, visibility, or
// inspector. Ids persist with the layout (view/layout.js), so a
// collapsed group stays collapsed across sessions; stale ids for
// deleted/imported-away groups are harmless and Expand All clears
// them. No DOM here; scene-outliner.js renders from these helpers.

const MAX_COLLAPSED_GROUPS = 5000;

// Validate/normalize persisted collapsed group ids: strings only,
// de-duplicated, order preserved, capped so corrupt storage can't
// bloat the layout forever.
export const normalizeCollapsedGroupIds = (raw) => {
  if (!Array.isArray(raw)) return [];
  const ids = [];
  const seen = new Set();
  for (const id of raw) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_COLLAPSED_GROUPS) break;
  }
  return ids;
};

export const isGroupCollapsed = (collapsedIds, id) => (
  collapsedIds.includes(id)
);

// Toggle one group; returns a new array (inputs never mutated).
export const toggleCollapsedGroup = (collapsedIds, id) => (
  isGroupCollapsed(collapsedIds, id)
    ? collapsedIds.filter((collapsedId) => collapsedId !== id)
    : normalizeCollapsedGroupIds([...collapsedIds, id])
);

// Collapse All unions every current group into the state (nested
// groups included, so expanding a parent still leaves inner groups
// collapsed); Expand All clears the state outright, stale ids too.
export const setAllGroupsCollapsed = (collapsedIds, groupIds, collapsed) => (
  collapsed
    ? normalizeCollapsedGroupIds([...collapsedIds, ...groupIds])
    : []
);

// Every group id in the scene, depth-first. Cycle-safe: corrupt
// hierarchies are repaired on import, but never loop forever here.
export const collectGroupIds = (scene) => {
  const ids = [];
  const seen = new Set();
  const walk = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = scene?.nodes?.[id];
    if (!node || node.kind !== 'group') return;
    ids.push(id);
    for (const child of node.children ?? []) walk(child);
  };
  for (const root of scene?.roots ?? []) walk(root);
  return ids;
};

// Ancestor group ids of a node, outermost first. Empty for roots
// and unknown ids.
export const ancestorGroupIds = (scene, id) => {
  const parents = new Map();
  const seen = new Set();
  const walk = (nodeId, parentId) => {
    if (seen.has(nodeId)) return;
    seen.add(nodeId);
    if (parentId) parents.set(nodeId, parentId);
    const node = scene?.nodes?.[nodeId];
    if (node?.kind === 'group') {
      for (const child of node.children ?? []) walk(child, nodeId);
    }
  };
  for (const root of scene?.roots ?? []) walk(root, null);
  const ancestors = [];
  let current = parents.get(id);
  while (current) {
    ancestors.unshift(current);
    current = parents.get(current);
  }
  return ancestors;
};

// Expand every ancestor of a node so its row is visible (used
// before inline rename of a selected node inside a collapsed
// group). The node's own collapsed state is untouched.
export const expandAncestors = (collapsedIds, scene, id) => {
  const ancestors = new Set(ancestorGroupIds(scene, id));
  if (!ancestors.size) return [...collapsedIds];
  return collapsedIds.filter((collapsedId) => !ancestors.has(collapsedId));
};

// A row is visible unless an ancestor group is collapsed; a
// collapsed group hides its children, never itself.
export const isOutlinerRowVisible = (scene, collapsedIds, id) => (
  ancestorGroupIds(scene, id).every(
    (ancestor) => !isGroupCollapsed(collapsedIds, ancestor),
  )
);

// Visible row ids in render order (depth-first, collapsed
// subtrees pruned). Selection/inspector are unaffected — this is
// only what the list draws.
export const visibleOutlinerIds = (scene, collapsedIds) => {
  const collapsed = new Set(collapsedIds);
  const ids = [];
  const seen = new Set();
  const walk = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = scene?.nodes?.[id];
    if (!node) return;
    ids.push(id);
    if (node.kind === 'group' && !collapsed.has(id)) {
      for (const child of node.children ?? []) walk(child);
    }
  };
  for (const root of scene?.roots ?? []) walk(root);
  return ids;
};
