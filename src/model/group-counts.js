// Group member counts (pure, tested): how much a group holds,
// for the outliner badge / hover breakdown and the inspector
// group header. "Objects" are descendant nodes of kind 'object'
// at any depth; subgroups, reference planes and figures count separately
// so the headline number is never inflated by structure.

const plural = (count, singular, pluralForm = `${singular}s`) => (
  `${count} ${count === 1 ? singular : pluralForm}`
);

// Counts for one group node; null for non-groups / missing ids.
// Cycle-safe: a corrupt hierarchy that loops back counts each
// node once instead of recursing forever.
export const groupCounts = (scene, id) => {
  const group = scene?.nodes?.[id];
  if (!group || group.kind !== 'group') return null;
  const counts = {
    directChildren: 0,
    directObjects: 0,
    directGroups: 0,
    directReferences: 0,
    directFigures: 0,
    totalObjects: 0,
    totalGroups: 0,
    totalReferences: 0,
    totalFigures: 0,
    totalDescendants: 0,
  };
  const seen = new Set([id]);
  const walk = (node, direct) => {
    for (const childId of node.children ?? []) {
      if (seen.has(childId)) continue;
      const child = scene.nodes[childId];
      if (!child) continue;
      seen.add(childId);
      counts.totalDescendants += 1;
      if (direct) counts.directChildren += 1;
      if (child.kind === 'object') {
        counts.totalObjects += 1;
        if (direct) counts.directObjects += 1;
      } else if (child.kind === 'group') {
        counts.totalGroups += 1;
        if (direct) counts.directGroups += 1;
        walk(child, false);
      } else if (child.kind === 'reference') {
        counts.totalReferences += 1;
        if (direct) counts.directReferences += 1;
      } else if (child.kind === 'figure') {
        counts.totalFigures += 1;
        if (direct) counts.directFigures += 1;
      }
    }
  };
  walk(group, true);
  return counts;
};

// The always-visible outliner badge: "12 objects".
export const formatGroupCountBadge = (counts) => (
  counts ? plural(counts.totalObjects, 'object') : ''
);

// Hover / inspector breakdown: total objects, subgroups and
// references when present, then the direct-children split.
export const formatGroupCountBreakdown = (counts) => {
  if (!counts) return '';
  const parts = [plural(counts.totalObjects, 'object')];
  if (counts.totalGroups) {
    parts.push(`in ${plural(counts.totalGroups, 'subgroup')}`);
  }
  if (counts.totalReferences) {
    parts.push(plural(counts.totalReferences, 'reference plane'));
  }
  if (counts.totalFigures) {
    parts.push(plural(counts.totalFigures, 'figure'));
  }
  const direct = [
    counts.directObjects ? plural(counts.directObjects, 'object') : null,
    counts.directGroups ? plural(counts.directGroups, 'group') : null,
    counts.directReferences
      ? plural(counts.directReferences, 'reference plane') : null,
    counts.directFigures ? plural(counts.directFigures, 'figure') : null,
  ].filter(Boolean);
  const directText = counts.directChildren
    ? `${plural(counts.directChildren, 'direct child', 'direct children')}`
      + (direct.length > 1 ? ` (${direct.join(', ')})` : '')
    : 'empty';
  return `${parts.join(' ')} · ${directText}`;
};
