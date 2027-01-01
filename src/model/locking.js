// Selection locks: every object, group and reference plane
// carries its own `locked` flag. A locked node cannot be
// selected — viewport clicks/marquee/hover skip it (clicks pass
// through to whatever is behind), element modes cannot pick its
// vertices/edges/faces, and the outliner row only unlocks /
// renames / reorders it. Locking a group locks its whole subtree
// effectively; each descendant's own flag is preserved
// underneath, so unlocking the group restores exactly what was
// there. Reference planes already had this flag (clicks pass
// through); it is now the same flag on every node kind.
//
// Locking is about selection, not existence: locked nodes still
// render normally, still cut/be cut as boolean modifiers, still
// collide in Walkthrough, and still move when an unlocked
// ancestor group is moved.

export const nodeLocked = (node) => node?.locked === true;

export const normalizeNodeLocked = (node) => {
  if (!node || typeof node !== 'object') return false;
  node.locked = node.locked === true;
  return node.locked;
};

export const setNodeLocked = (node, locked) => {
  if (!node || typeof node !== 'object') return false;
  node.locked = locked === true;
  return node.locked;
};

// Parent map (first claim wins), shared by the chain walks.
// Cycle-safe for corrupt hierarchies via visited sets below.
const parentMap = (scene) => {
  const parents = new Map();
  for (const node of Object.values(scene?.nodes ?? {})) {
    if (node?.kind !== 'group' || !Array.isArray(node.children)) continue;
    for (const child of node.children) {
      if (!parents.has(child)) parents.set(child, node.id);
    }
  }
  return parents;
};

// [id, parent, grandparent, …] — the chain a lock can sit on.
export const lockChainOf = (scene, id) => {
  const nodes = scene?.nodes ?? {};
  if (!nodes[id]) return [];
  const parents = parentMap(scene);
  const chain = [id];
  const seen = new Set(chain);
  let parent = parents.get(id);
  while (parent && nodes[parent] && !seen.has(parent)) {
    chain.push(parent);
    seen.add(parent);
    parent = parents.get(parent);
  }
  return chain;
};

// Library instances (library-item.js) are transform-only: the
// instance group itself selects/moves/rotates/scales, but every
// descendant is library-internal — unselectable in every mode
// (Ctrl-drill included), so geometry/materials cannot be edited
// in place. This is a distinct lock from the padlock flag:
// Unlock All and padlock toggles never clear it; only opening
// the item JSON directly edits the object.
export const isLibraryInstanceNode = (node) => Boolean(
  node?.library?.variants?.length,
);

// Nearest strict ancestor that is a library instance, or null.
export const libraryInstanceAncestorId = (scene, id) => (
  lockChainOf(scene, id).slice(1).find(
    (chainId) => isLibraryInstanceNode(scene?.nodes?.[chainId]),
  ) ?? null
);

export const isLibraryInternal = (scene, id) => (
  libraryInstanceAncestorId(scene, id) !== null
);

// Effective lock: own flag, any ancestor group's, or being
// inside a library instance.
export const effectiveLocked = (scene, id) => (
  isLibraryInternal(scene, id)
  || lockChainOf(scene, id).some((chainId) => nodeLocked(scene.nodes[chainId]))
);

// Nearest node on the chain carrying the lock (itself first), or
// null — names the group to unlock for an inherited lock.
export const lockingNodeId = (scene, id) => (
  lockChainOf(scene, id).find(
    (chainId) => nodeLocked(scene?.nodes?.[chainId]),
  ) ?? null
);

export const anyNodeLocked = (scene) => Object.values(scene?.nodes ?? {})
  .some((node) => nodeLocked(node));
