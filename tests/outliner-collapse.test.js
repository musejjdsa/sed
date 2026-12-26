// Outliner group collapse/expand (v1.37.1): disclosure triangle
// + Left/Right tree keys, Collapse/Expand All context items,
// state persisted with the layout by node id. List presentation
// only — scene/selection/inspector untouched, so a selected
// child inside a collapsed group stays selected/editable and
// rename expands its ancestors to reach the inline editor.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ancestorGroupIds, collectGroupIds, expandAncestors,
  isGroupCollapsed, isOutlinerRowVisible, normalizeCollapsedGroupIds,
  setAllGroupsCollapsed, toggleCollapsedGroup, visibleOutlinerIds,
} from '../src/view/outliner-state.js';
import { DEFAULT_LAYOUT, normalizeLayout } from '../src/view/layout.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';
import { serializeScene } from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];

// outer group > inner group > a, plus b in outer, plus root c.
const scene = () => ({
  roots: ['outer', 'c'],
  nodes: {
    outer: { id: 'outer', kind: 'group', children: ['inner', 'b'] },
    inner: { id: 'inner', kind: 'group', children: ['a'] },
    a: { id: 'a', kind: 'object' },
    b: { id: 'b', kind: 'object' },
    c: { id: 'c', kind: 'object' },
  },
});

test('normalize: strings only, deduped, junk -> empty', () => {
  assert.deepEqual(normalizeCollapsedGroupIds(null), []);
  assert.deepEqual(normalizeCollapsedGroupIds('outer'), []);
  assert.deepEqual(
    normalizeCollapsedGroupIds(['outer', 'outer', 7, '', null, 'inner']),
    ['outer', 'inner'],
  );
});

test('toggle + collapse/expand all, inputs never mutated', () => {
  const start = ['inner'];
  assert.deepEqual(toggleCollapsedGroup(start, 'outer'), ['inner', 'outer']);
  assert.deepEqual(toggleCollapsedGroup(start, 'inner'), []);
  assert.deepEqual(start, ['inner']);
  assert.equal(isGroupCollapsed(start, 'inner'), true);
  assert.equal(isGroupCollapsed(start, 'outer'), false);
  // Collapse All unions nested groups; Expand All clears stale too.
  assert.deepEqual(
    setAllGroupsCollapsed(['stale'], collectGroupIds(scene()), true),
    ['stale', 'outer', 'inner'],
  );
  assert.deepEqual(setAllGroupsCollapsed(['outer', 'stale'], [], false), []);
});

test('visible rows: collapsed group hides children, never itself', () => {
  assert.deepEqual(collectGroupIds(scene()), ['outer', 'inner']);
  assert.deepEqual(visibleOutlinerIds(scene(), []),
    ['outer', 'inner', 'a', 'b', 'c']);
  assert.deepEqual(visibleOutlinerIds(scene(), ['inner']),
    ['outer', 'inner', 'b', 'c']);
  assert.deepEqual(visibleOutlinerIds(scene(), ['outer']), ['outer', 'c']);
  // Nested state survives: expanding outer leaves inner collapsed.
  assert.deepEqual(visibleOutlinerIds(scene(), ['outer', 'inner']),
    ['outer', 'c']);
  assert.equal(isOutlinerRowVisible(scene(), ['outer'], 'outer'), true);
  assert.equal(isOutlinerRowVisible(scene(), ['outer'], 'a'), false);
  assert.equal(isOutlinerRowVisible(scene(), ['inner'], 'b'), true);
});

test('ancestors + expandAncestors for rename inside collapsed group', () => {
  assert.deepEqual(ancestorGroupIds(scene(), 'a'), ['outer', 'inner']);
  assert.deepEqual(ancestorGroupIds(scene(), 'c'), []);
  assert.deepEqual(ancestorGroupIds(scene(), 'missing'), []);
  assert.deepEqual(
    expandAncestors(['outer', 'inner', 'other'], scene(), 'a'), ['other'],
  );
  // Own collapsed state untouched when renaming the group itself.
  assert.deepEqual(expandAncestors(['outer'], scene(), 'outer'), ['outer']);
});

test('layout persistence: round-trips by id, legacy/junk defaults empty', () => {
  assert.deepEqual([...DEFAULT_LAYOUT.collapsedOutlinerGroups], []);
  assert.deepEqual(
    normalizeLayout({ collapsedOutlinerGroups: ['n3', 'n3', 4] }, VIEWS)
      .collapsedOutlinerGroups,
    ['n3'],
  );
  assert.deepEqual(
    normalizeLayout({}, VIEWS).collapsedOutlinerGroups, [],
  );
  assert.deepEqual(
    normalizeLayout({ collapsedOutlinerGroups: 'n3' }, VIEWS)
      .collapsedOutlinerGroups,
    [],
  );
});

test('context menu: group toggle + collapse/expand all disabled states', () => {
  const base = {
    selectionCount: 1, rootCount: 1, hasGroup: true,
    canMergeWeld: false, visibility: 'on',
    siblingIndex: 0, siblingCount: 1,
    isGroup: true, hasAnyGroup: true,
  };
  const expanded = buildOutlinerContextMenu({
    ...base, groupCollapsed: false,
    anyGroupCollapsed: false, anyGroupExpanded: true,
  });
  const byId = Object.fromEntries(
    expanded.filter((i) => !i.separator).map((i) => [i.id, i]),
  );
  assert.equal(byId['toggle-collapse-group'].label, 'Collapse Group');
  assert.equal(byId['collapse-all-groups'].disabled, false);
  assert.equal(byId['expand-all-groups'].disabled, true);
  const collapsed = buildOutlinerContextMenu({
    ...base, groupCollapsed: true,
    anyGroupCollapsed: true, anyGroupExpanded: false,
  });
  const byId2 = Object.fromEntries(
    collapsed.filter((i) => !i.separator).map((i) => [i.id, i]),
  );
  assert.equal(byId2['toggle-collapse-group'].label, 'Expand Group');
  assert.equal(byId2['collapse-all-groups'].disabled, true);
  assert.equal(byId2['expand-all-groups'].disabled, false);
  // No groups anywhere: no collapse items (legacy callers too).
  const plain = buildOutlinerContextMenu({
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: false, visibility: 'on',
  });
  assert.ok(!plain.some((i) => i.id?.includes('collapse')));
});

test('collapse is list-only: scene JSON + selection carry no trace', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  store.selectNodes([a, b]);
  store.groupSelected();
  const [group] = store.selection.nodes;
  store.selectNodes([a]); // child inside the group
  const json = serializeScene(store.scene);
  assert.ok(!json.includes('collapsed'));
  // Selection of the hidden child is ordinary store state; the
  // outliner hiding its row cannot disturb it or the inspector.
  assert.deepEqual(store.selection.nodes, [a]);
  assert.ok(group);
});

test('wiring: disclosure, aria-expanded, tree keys, persistence event', () => {
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /data-disclosure/);
  assert.match(outliner, /aria-expanded=/);
  assert.match(outliner, /role="tree"/);
  assert.match(outliner, /ArrowRight/);
  assert.match(outliner, /ArrowLeft/);
  assert.match(outliner, /toggleGroupCollapsed/);
  assert.match(outliner, /outliner-collapse-change/);
  assert.match(outliner, /expandOutlinerAncestors/); // rename reaches hidden rows
  // Disclosure click must not select: handler only toggles.
  assert.match(
    outliner,
    /data-disclosure[\s\S]{0,300}toggleGroupCollapsed\(button\.dataset\.disclosure\)/,
  );
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /outliner\.collapsedGroupIds = this\.layout\.collapsedOutlinerGroups/);
  assert.match(app, /outliner-collapse-change/);
  assert.match(app, /saveLayout\(\)/);
  const css = source('../css/style.css');
  assert.match(css, /\.outliner-disclosure/);
});
