// Pure outliner display/collapse/filter state: which group rows
// hide their children in the Scene list, (optionally, on by
// default) how instances nest beneath a display parent, and how
// the type-to-filter box prunes rows. This is
// editor/layout state only — nesting/collapsing never changes
// the scene hierarchy, selection, visibility, or inspector. Ids
// persist with the layout (view/layout.js), so collapsed rows
// stay collapsed across sessions; stale ids for deleted/
// imported-away nodes are harmless and Expand All clears them.
// No DOM here; scene-outliner.js renders from these helpers.

const MAX_COLLAPSED_ROWS = 5000;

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
    if (ids.length >= MAX_COLLAPSED_ROWS) break;
  }
  return ids;
};

// Instance-parent collapse uses the same persisted-id shape.
export const normalizeCollapsedInstanceIds = normalizeCollapsedGroupIds;
export const isInstanceCollapsed = (collapsedIds, id) => (
  collapsedIds.includes(id)
);
export const toggleCollapsedInstance = (collapsedIds, id) => (
  isInstanceCollapsed(collapsedIds, id)
    ? collapsedIds.filter((collapsedId) => collapsedId !== id)
    : normalizeCollapsedInstanceIds([...collapsedIds, id])
);
export const setAllInstancesCollapsed = (
  collapsedIds, parentIds, collapsed,
) => (
  collapsed
    ? normalizeCollapsedInstanceIds([...collapsedIds, ...parentIds])
    : []
);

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

// --- library subtree visibility ------------------------------------
// A placed library instance is one object in the list by default
// (shadow-DOM-like): its internal subtree does not render as rows,
// has no disclosure chevron, and search does not match inside it.
// Right-click Show/Hide Subtree sets node.showLibrarySubtree
// explicitly (persisted in scene JSON); absent means follow the
// Auto-expand Library Subtrees preference (default off).
export const isLibraryInstance = (node) => Boolean(
  node?.kind === 'group' && node.library?.variants?.length,
);
export const isLibrarySubtreeShown = (node, autoExpand = false) => (
  isLibraryInstance(node)
  && (typeof node.showLibrarySubtree === 'boolean'
    ? node.showLibrarySubtree : Boolean(autoExpand))
);

// Ids strictly inside a library instance (never the instance).
export const libraryInternalIds = (scene) => {
  const ids = new Set(); const seen = new Set();
  const walk = (id, inside) => {
    if (seen.has(id) || !scene?.nodes?.[id]) return;
    seen.add(id);
    if (inside) ids.add(id);
    const node = scene.nodes[id];
    if (node.kind === 'group') {
      const childInside = inside || isLibraryInstance(node);
      for (const child of node.children ?? []) walk(child, childInside);
    }
  };
  for (const root of scene?.roots ?? []) walk(root, false);
  return ids;
};

// --- instance display nesting --------------------------------------
// Objects sharing a meshId are instances. For display only, the
// earliest-created node in each set is the parent and every other
// instance nests beneath it, wherever those nodes actually live
// in the scene hierarchy. "Earliest-created" is the numeric node
// id suffix SED assigns on creation (n12 before n30), falling
// back to scene insertion order for imported/foreign ids. If the
// parent is deleted, the next-earliest survivor becomes parent.
// Actual parentage (groups/roots) is untouched: drag reparent,
// reorder, visibility inheritance and serialization all keep
// using the real hierarchy.

const creationOrder = (scene) => {
  const insertion = new Map(
    Object.keys(scene?.nodes ?? {}).map((id, index) => [id, index]),
  );
  const numeric = (id) => {
    const match = /(\d+)$/.exec(id);
    return match ? Number(match[1]) : null;
  };
  return (a, b) => {
    const na = numeric(a);
    const nb = numeric(b);
    if (na !== null && nb !== null && na !== nb) return na - nb;
    return (insertion.get(a) ?? 0) - (insertion.get(b) ?? 0);
  };
};

// Map meshId -> instance ids in creation order (sets of 2+ only).
export const collectInstanceSets = (scene) => {
  const byMesh = new Map();
  // Library-internal objects never nest in the display tree: a
  // hidden subtree must not leak rows under an outside instance
  // parent (linked duplicates share internal meshIds).
  const internal = libraryInternalIds(scene);
  for (const node of Object.values(scene?.nodes ?? {})) {
    if (node?.kind !== 'object' || !node.meshId || internal.has(node.id)) continue;
    if (!byMesh.has(node.meshId)) byMesh.set(node.meshId, []);
    byMesh.get(node.meshId).push(node.id);
  }
  const compare = creationOrder(scene);
  for (const [meshId, ids] of byMesh) {
    if (ids.length < 2) byMesh.delete(meshId);
    else ids.sort(compare);
  }
  return byMesh;
};

// Actual hierarchy facts: parent/index per reachable node, plus
// the reachable set. Cycle-safe like collectGroupIds.
const actualHierarchy = (scene) => {
  const parentById = new Map();
  const indexById = new Map();
  const reachable = new Set();
  const walk = (id, parentId, index) => {
    if (reachable.has(id) || !scene?.nodes?.[id]) return;
    reachable.add(id);
    parentById.set(id, parentId);
    indexById.set(id, index);
    const node = scene.nodes[id];
    if (node.kind === 'group') {
      (node.children ?? []).forEach((child, at) => walk(child, id, at));
    }
  };
  (scene?.roots ?? []).forEach((id, at) => walk(id, null, at));
  return { parentById, indexById, reachable };
};

// Display-parent relationships for one scene. A set only nests
// when its parent is reachable in the actual hierarchy —
// otherwise children stay at their actual locations rather than
// vanishing under an unreachable parent. (A parent inside a
// collapsed group still nests: the whole display subtree hides
// with that group, which is the sensible reading.)
export const instanceDisplayRelations = (scene) => {
  const { reachable } = actualHierarchy(scene);
  const parentById = new Map(); // nested instance -> display parent
  const childrenByParent = new Map(); // display parent -> [instances]
  const countById = new Map(); // any instance -> set size
  for (const ids of collectInstanceSets(scene).values()) {
    for (const id of ids) countById.set(id, ids.length);
    const [parent, ...children] = ids;
    if (!reachable.has(parent)) continue;
    childrenByParent.set(parent, children);
    for (const child of children) parentById.set(child, parent);
  }
  return { parentById, childrenByParent, countById };
};

export const collectInstanceParentIds = (scene) => [
  ...instanceDisplayRelations(scene).childrenByParent.keys(),
];

// The display tree the outliner renders: actual hierarchy order,
// except nested instances are lifted out of their actual slots
// and appear under their display parent. Every reachable node
// appears exactly once. Entry fields keep actual and display
// parentage separate so drag/reorder/context actions can keep
// operating on the real hierarchy:
//   { id, depth, actualParentId, actualSiblingIndex,
//     displayParentId, displayChildren, instanceCount,
//     isInstanceParent, instanceParentId, groupCollapsed,
//     instanceCollapsed }
export const buildOutlinerDisplayTree = (scene, options = {}) => {
  const nestInstances = options.nestInstances !== false;
  const autoExpandLibrary = options.autoExpandLibrarySubtrees === true;
  const collapsedGroups = new Set(options.collapsedGroupIds ?? []);
  const collapsedInstances = new Set(options.collapsedInstanceIds ?? []);
  const { parentById: actualParent, indexById } = actualHierarchy(scene);
  const relations = instanceDisplayRelations(scene);
  const nestedElsewhere = nestInstances
    ? new Set(relations.parentById.keys())
    : new Set();
  const seen = new Set();
  const build = (id, depth, displayParentId) => {
    if (seen.has(id) || !scene?.nodes?.[id]) return null;
    seen.add(id);
    const node = scene.nodes[id];
    const librarySubtreeHidden = isLibraryInstance(node)
      && !isLibrarySubtreeShown(node, autoExpandLibrary);
    const groupCollapsed = node.kind === 'group'
      && !librarySubtreeHidden && collapsedGroups.has(id);
    const instanceChildren = nestInstances
      ? relations.childrenByParent.get(id) ?? []
      : [];
    const instanceCollapsed = instanceChildren.length > 0
      && collapsedInstances.has(id);
    const displayChildren = [];
    if (node.kind === 'group' && !groupCollapsed && !librarySubtreeHidden) {
      for (const child of node.children ?? []) {
        if (nestedElsewhere.has(child)) continue;
        const entry = build(child, depth + 1, id);
        if (entry) displayChildren.push(entry);
      }
    }
    if (!instanceCollapsed) {
      for (const child of instanceChildren) {
        const entry = build(child, depth + 1, id);
        if (entry) displayChildren.push(entry);
      }
    }
    return {
      id,
      depth,
      actualParentId: actualParent.get(id) ?? null,
      actualSiblingIndex: indexById.get(id) ?? 0,
      displayParentId,
      displayChildren,
      instanceCount: relations.countById.get(id) ?? 0,
      isInstanceParent: instanceChildren.length > 0,
      instanceParentId: nestInstances
        ? relations.parentById.get(id) ?? null
        : null,
      groupCollapsed,
      librarySubtreeHidden,
      instanceCollapsed,
      // Actual group children lifted under an instance parent
      // elsewhere (display only), for the row tooltip.
      nestedElsewhereCount: node.kind === 'group'
        ? (node.children ?? [])
          .filter((child) => nestedElsewhere.has(child)).length
        : 0,
    };
  };
  const roots = [];
  for (const id of scene?.roots ?? []) {
    if (nestedElsewhere.has(id)) continue;
    const entry = build(id, 0, null);
    if (entry) roots.push(entry);
  }
  return roots;
};

export const flattenOutlinerDisplayTree = (tree) => {
  const entries = [];
  const walk = (entry) => {
    entries.push(entry);
    for (const child of entry.displayChildren) walk(child);
  };
  for (const entry of tree ?? []) walk(entry);
  return entries;
};

// Expand whatever hides a node's row — actual ancestor groups,
// plus (when nesting) its instance parent's collapse and that
// parent's actual ancestors — so inline rename has a row to
// edit in. The node's own collapse state is untouched.
export const expandOutlinerAncestors = (state, scene, id, options = {}) => {
  const nestInstances = options.nestInstances !== false;
  const parent = nestInstances
    ? instanceDisplayRelations(scene).parentById.get(id)
    : null;
  if (!parent) {
    return {
      collapsedGroupIds: expandAncestors(
        state?.collapsedGroupIds ?? [], scene, id,
      ),
      collapsedInstanceIds: [...(state?.collapsedInstanceIds ?? [])],
    };
  }
  // Nested: the row lives under its display parent, so only the
  // parent's actual ancestors + instance collapse hide it — the
  // instance's own actual group collapse does not.
  return {
    collapsedGroupIds: expandAncestors(
      state?.collapsedGroupIds ?? [], scene, parent,
    ),
    collapsedInstanceIds: (state?.collapsedInstanceIds ?? [])
      .filter((collapsedId) => collapsedId !== parent),
  };
};

// A row is visible unless an ancestor group is collapsed (or,
// when nesting, its instance parent is collapsed / hidden); a
// collapsed row hides its display children, never itself.
export const isOutlinerRowVisible = (scene, collapsedIds, id, options = {}) => (
  visibleOutlinerIds(scene, collapsedIds, options).includes(id)
);

// Visible row ids in render order (display tree, collapsed
// subtrees pruned). Selection/inspector are unaffected — this is
// only what the list draws. A non-empty options.filterQuery
// switches to the filtered tree (collapse overridden, below).
export const visibleOutlinerIds = (scene, collapsedIds, options = {}) => (
  flattenOutlinerDisplayTree(filteredOutlinerDisplayTree(scene, {
    nestInstances: options.nestInstances,
    collapsedGroupIds: collapsedIds,
    collapsedInstanceIds: options.collapsedInstanceIds ?? [],
    autoExpandLibrarySubtrees: options.autoExpandLibrarySubtrees,
    filterQuery: options.filterQuery ?? '',
  }).tree).map((entry) => entry.id)
);

// --- type-to-filter --------------------------------------------------
// The filter box above the list matches node names by
// case-insensitive substring. A row stays when it matches, when
// a display descendant matches (ancestors shown, so a match deep
// in a group/instance nest keeps its context), or when a display
// ancestor matches (filtering a group/instance-parent name
// reveals its contents). Everything else prunes. Entries are
// annotated filterMatch so the list can dim context rows.
// Filtering overrides collapse for display only — the persisted
// collapsed ids are never mutated, so clearing the filter
// restores the exact previous list. The query itself is
// component state, never persisted or serialized.

// Matching form of a raw query: trimmed, lower-cased; '' means
// no filtering. Non-strings normalize to ''.
export const normalizeOutlinerFilter = (raw) => (
  typeof raw === 'string' ? raw.trim().toLowerCase() : ''
);

export const outlinerNameMatches = (name, normalizedQuery) => (
  normalizedQuery !== ''
  && typeof name === 'string'
  && name.toLowerCase().includes(normalizedQuery)
);

// Prune a display tree to matches + ancestors + descendants of
// matches. Input entries are not mutated (kept entries are
// shallow copies with pruned displayChildren + filterMatch).
// Returns { tree, query, matchCount, shownCount, totalCount }:
// matchCount counts name matches only, shownCount the rows left
// standing, totalCount every row in the input tree. An empty
// query returns the tree untouched with matchCount = totalCount.
export const filterOutlinerTree = (tree, scene, rawQuery) => {
  const query = normalizeOutlinerFilter(rawQuery);
  const totalCount = flattenOutlinerDisplayTree(tree).length;
  if (!query) {
    return {
      tree, query, matchCount: totalCount, shownCount: totalCount, totalCount,
    };
  }
  let matchCount = 0;
  let shownCount = 0;
  const prune = (entry, ancestorMatched) => {
    const match = outlinerNameMatches(scene?.nodes?.[entry.id]?.name, query);
    if (match) matchCount += 1;
    const children = [];
    for (const child of entry.displayChildren) {
      const kept = prune(child, ancestorMatched || match);
      if (kept) children.push(kept);
    }
    if (!match && !ancestorMatched && children.length === 0) return null;
    shownCount += 1;
    return { ...entry, displayChildren: children, filterMatch: match };
  };
  const filtered = [];
  for (const entry of tree ?? []) {
    const kept = prune(entry, false);
    if (kept) filtered.push(kept);
  }
  return { tree: filtered, query, matchCount, shownCount, totalCount };
};

// The tree the outliner renders for one filter state. With a
// query, the display tree builds with collapse overridden (no
// collapsed groups/instances) so matches inside collapsed
// subtrees still surface with their ancestors; without one it
// is the plain collapsed display tree. Same return shape as
// filterOutlinerTree.
export const filteredOutlinerDisplayTree = (scene, options = {}) => {
  const query = normalizeOutlinerFilter(options.filterQuery);
  const tree = buildOutlinerDisplayTree(scene, {
    nestInstances: options.nestInstances,
    collapsedGroupIds: query ? [] : options.collapsedGroupIds ?? [],
    collapsedInstanceIds: query ? [] : options.collapsedInstanceIds ?? [],
    // Filtering overrides collapse, never a hidden library
    // subtree: search matches the instance row only.
    autoExpandLibrarySubtrees: options.autoExpandLibrarySubtrees,
  });
  return filterOutlinerTree(tree, scene, query);
};
