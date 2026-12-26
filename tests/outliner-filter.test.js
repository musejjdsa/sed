// Outliner filter/search box (v1.54.0, UX queue 7/8):
// type-to-filter rows by name substring, ancestors shown,
// descendants of matches shown, clear button, Escape clears,
// match count. Pure model in view/outliner-state.js; filtering
// overrides collapse for display only and never mutates the
// scene, the display tree, or persisted collapse state.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildOutlinerDisplayTree, filterOutlinerTree,
  filteredOutlinerDisplayTree, flattenOutlinerDisplayTree,
  normalizeOutlinerFilter, outlinerNameMatches, visibleOutlinerIds,
} from '../src/view/outliner-state.js';

import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const flatIds = (tree) => flattenOutlinerDisplayTree(tree).map((e) => e.id);

// Building > Floor 1 > [Door, Window], Building > Roof, plus a
// root Tree. Instances: Door (1) shares Door's meshId and lives
// at root, so it displays nested under Door when nesting is on.
const scene = () => ({
  roots: ['building', 'tree', 'door2'],
  nodes: {
    building: {
      id: 'building', kind: 'group', name: 'Building',
      children: ['floor', 'roof'],
    },
    floor: {
      id: 'floor', kind: 'group', name: 'Floor 1',
      children: ['door', 'window'],
    },
    door: { id: 'door', kind: 'object', name: 'Door', meshId: 'mesh-door' },
    window: { id: 'window', kind: 'object', name: 'Window', meshId: 'mesh-win' },
    roof: { id: 'roof', kind: 'object', name: 'Roof', meshId: 'mesh-roof' },
    tree: { id: 'tree', kind: 'object', name: 'Tree', meshId: 'mesh-tree' },
    door2: { id: 'door2', kind: 'object', name: 'Door (1)', meshId: 'mesh-door' },
  },
});

test('normalize: trim/lowercase, non-strings and blanks are empty', () => {
  assert.equal(normalizeOutlinerFilter('  DoOR '), 'door');
  assert.equal(normalizeOutlinerFilter(''), '');
  assert.equal(normalizeOutlinerFilter('   '), '');
  assert.equal(normalizeOutlinerFilter(null), '');
  assert.equal(normalizeOutlinerFilter(42), '');
  assert.equal(outlinerNameMatches('Door (1)', 'door'), true);
  assert.equal(outlinerNameMatches('Door', ''), false);
  assert.equal(outlinerNameMatches(undefined, 'door'), false);
});

test('filter: match keeps ancestors, prunes the rest, counts', () => {
  const s = scene();
  const before = JSON.stringify(s);
  const result = filteredOutlinerDisplayTree(s, { filterQuery: 'window' });
  assert.deepEqual(flatIds(result.tree), ['building', 'floor', 'window']);
  assert.equal(result.matchCount, 1);
  assert.equal(result.shownCount, 3);
  assert.equal(result.totalCount, 7);
  const entries = Object.fromEntries(
    flattenOutlinerDisplayTree(result.tree).map((e) => [e.id, e]),
  );
  assert.equal(entries.window.filterMatch, true);
  assert.equal(entries.floor.filterMatch, false); // ancestor context
  assert.equal(entries.building.filterMatch, false);
  assert.equal(entries.window.depth, 2); // depth stays coherent
  assert.equal(JSON.stringify(s), before); // scene untouched
});

test('filter: case-insensitive substring, multiple matches', () => {
  const result = filteredOutlinerDisplayTree(scene(), {
    filterQuery: 'DOOR',
  });
  // Door + nested Door (1) match; Building/Floor are ancestors.
  assert.deepEqual(flatIds(result.tree),
    ['building', 'floor', 'door', 'door2']);
  assert.equal(result.matchCount, 2);
  assert.equal(result.shownCount, 4);
});

test('filter: matching group reveals its descendants', () => {
  const result = filteredOutlinerDisplayTree(scene(), {
    filterQuery: 'floor',
  });
  assert.deepEqual(flatIds(result.tree),
    ['building', 'floor', 'door', 'door2', 'window']);
  assert.equal(result.matchCount, 1);
  const entries = Object.fromEntries(
    flattenOutlinerDisplayTree(result.tree).map((e) => [e.id, e]),
  );
  assert.equal(entries.door.filterMatch, false); // descendant context
});

test('filter: nested instance match shows its display parent', () => {
  const result = filteredOutlinerDisplayTree(scene(), {
    filterQuery: 'door (1)',
  });
  // Display ancestors (Door, Floor, Building), not actual root.
  assert.deepEqual(flatIds(result.tree),
    ['building', 'floor', 'door', 'door2']);
  assert.equal(result.matchCount, 1);
  // Nesting off: the same match is a root row, no ancestors.
  const flat = filteredOutlinerDisplayTree(scene(), {
    nestInstances: false,
    filterQuery: 'door (1)',
  });
  assert.deepEqual(flatIds(flat.tree), ['door2']);
});

test('filter: overrides collapse for display, state untouched', () => {
  const s = scene();
  const collapsedGroupIds = ['building', 'floor'];
  const collapsedInstanceIds = ['door'];
  // Unfiltered, everything under Building is hidden.
  assert.deepEqual(
    visibleOutlinerIds(s, collapsedGroupIds, { collapsedInstanceIds }),
    ['building', 'tree'],
  );
  // Filtered, the match surfaces with ancestors despite collapse.
  const result = filteredOutlinerDisplayTree(s, {
    collapsedGroupIds,
    collapsedInstanceIds,
    filterQuery: 'window',
  });
  assert.deepEqual(flatIds(result.tree), ['building', 'floor', 'window']);
  assert.deepEqual(collapsedGroupIds, ['building', 'floor']);
  assert.deepEqual(collapsedInstanceIds, ['door']);
  // visibleOutlinerIds honours the same option.
  assert.deepEqual(
    visibleOutlinerIds(s, collapsedGroupIds, {
      collapsedInstanceIds,
      filterQuery: 'window',
    }),
    ['building', 'floor', 'window'],
  );
});

test('filter: empty query is the plain collapsed tree, counts total', () => {
  const s = scene();
  const plain = buildOutlinerDisplayTree(s, {
    collapsedGroupIds: ['floor'],
  });
  const result = filteredOutlinerDisplayTree(s, {
    collapsedGroupIds: ['floor'],
    filterQuery: '  ',
  });
  assert.deepEqual(flatIds(result.tree), flatIds(plain));
  assert.equal(result.query, '');
  assert.equal(result.matchCount, result.totalCount);
  assert.equal(result.shownCount, result.totalCount);
});

test('filter: no matches, empty scene, input tree not mutated', () => {
  const s = scene();
  const tree = buildOutlinerDisplayTree(s);
  const treeBefore = JSON.stringify(tree);
  const none = filterOutlinerTree(tree, s, 'zzz');
  assert.deepEqual(none.tree, []);
  assert.equal(none.matchCount, 0);
  assert.equal(none.shownCount, 0);
  assert.equal(none.totalCount, 7);
  assert.equal(JSON.stringify(tree), treeBefore);
  const empty = filteredOutlinerDisplayTree(
    { roots: [], nodes: {} }, { filterQuery: 'door' },
  );
  assert.deepEqual(empty.tree, []);
  assert.equal(empty.totalCount, 0);
});

test('context menu: collapse items disable while filtering', () => {
  const state = {
    selectionCount: 1, rootCount: 1, hasGroup: true,
    canMergeWeld: false, canMakeSingleUser: false,
    visibility: 'on', siblingIndex: 0, siblingCount: 1,
    isGroup: true, groupCollapsed: false, hasAnyGroup: true,
    anyGroupCollapsed: true, anyGroupExpanded: true,
    isInstanceParent: true, instancesCollapsed: false,
    hasAnyInstanceParent: true, anyInstancesCollapsed: true,
    anyInstancesExpanded: true, moveTargets: [],
    canMoveToRoot: false,
  };
  const collapseIds = [
    'toggle-collapse-group', 'toggle-collapse-instances',
    'collapse-all-groups', 'expand-all-groups',
    'collapse-all-instances', 'expand-all-instances',
  ];
  const byId = (items) => Object.fromEntries(
    items.filter((i) => !i.separator).map((i) => [i.id, i]),
  );
  const plain = byId(buildOutlinerContextMenu(state));
  for (const id of collapseIds) assert.equal(plain[id].disabled, false, id);
  const filtering = byId(buildOutlinerContextMenu(
    { ...state, filtering: true },
  ));
  for (const id of collapseIds) {
    assert.equal(filtering[id].disabled, true, id);
  }
});

test('wiring: search box, clear, Escape, count, caret restore', () => {
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /data-outliner-filter/);
  assert.match(outliner, /placeholder="Filter by name…"/);
  assert.match(outliner, /data-outliner-filter-clear/);
  assert.match(outliner, /outliner-filter-count/);
  assert.match(outliner, /matchCount\} \/ \$\{filtered\.totalCount\}/);
  // Escape clears (capture, before sed-input revert+blur).
  assert.match(outliner, /event\.key !== 'Escape' \|\| !this\.filterQuery/);
  assert.match(outliner, /this\.clearFilter\(\)/);
  // Typing filters live; caret survives the re-render.
  assert.match(outliner, /addEventListener\('input'/);
  assert.match(outliner, /selectionOffsets/);
  assert.match(outliner, /setSelectionRange/);
  // Context rows dim; disclosures disable while filtering.
  assert.match(outliner, /outliner-filter-context/);
  assert.match(outliner, /Clear the filter to collapse\/expand/);
  assert.match(outliner, /No matches for/);
  const input = source('../src/components/controls/sed-input.js');
  assert.match(input, /get selectionStart\(\)/);
  assert.match(input, /setSelectionRange\(start, end = start\)/);
  const css = source('../css/style.css');
  assert.match(css, /\.outliner-filter \{/);
  assert.match(css, /\.outliner-filter-context/);
});
