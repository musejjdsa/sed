// Nest instances in outliner (v1.45.0): optional, on by
// default. Other instances display beneath the earliest-created
// node sharing their meshId, collapsible like groups. Display
// only — actual hierarchy (drag reparent, reorder, eye
// inheritance, serialization) is untouched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildOutlinerDisplayTree, collectInstanceParentIds,
  collectInstanceSets, expandOutlinerAncestors,
  flattenOutlinerDisplayTree, instanceDisplayRelations,
  visibleOutlinerIds,
} from '../src/view/outliner-state.js';
import { DEFAULT_LAYOUT, normalizeLayout } from '../src/view/layout.js';
import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import { buildOutlinerContextMenu } from '../src/components/outliner-menu-model.js';
import { Store } from '../src/app/store.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
const flatIds = (tree) => flattenOutlinerDisplayTree(tree).map((e) => e.id);

// Instances of mesh-1 live in three places: parent n3 at root,
// n10 in Group A, n20 in Group B. Node insertion order puts n10
// first — earliest-created is the numeric id, so n3 is parent.
const scene = () => ({
  roots: ['ga', 'gb', 'n3'],
  nodes: {
    n10: { id: 'n10', kind: 'object', name: 'Box (1)', meshId: 'mesh-1' },
    ga: { id: 'ga', kind: 'group', name: 'Group A', children: ['n10', 'other'] },
    other: { id: 'other', kind: 'object', name: 'Other', meshId: 'mesh-2' },
    gb: { id: 'gb', kind: 'group', name: 'Group B', children: ['n20'] },
    n20: { id: 'n20', kind: 'object', name: 'Box (2)', meshId: 'mesh-1' },
    n3: { id: 'n3', kind: 'object', name: 'Box', meshId: 'mesh-1' },
  },
});

test('display tree: instances nest under earliest-created parent', () => {
  const s = scene();
  const before = JSON.stringify(s);
  assert.deepEqual(collectInstanceSets(s).get('mesh-1'),
    ['n3', 'n10', 'n20']);
  assert.deepEqual(collectInstanceParentIds(s), ['n3']);
  const tree = buildOutlinerDisplayTree(s);
  // Lifted out of Groups A/B, shown under n3 in creation order.
  assert.deepEqual(flatIds(tree), ['ga', 'other', 'gb', 'n3', 'n10', 'n20']);
  const entries = Object.fromEntries(
    flattenOutlinerDisplayTree(tree).map((e) => [e.id, e]),
  );
  assert.equal(entries.n3.isInstanceParent, true);
  assert.equal(entries.n3.instanceCount, 3);
  assert.equal(entries.n10.instanceParentId, 'n3');
  assert.equal(entries.n10.displayParentId, 'n3');
  assert.equal(entries.n10.depth, 1);
  // Actual hierarchy preserved for drag/reorder/context actions.
  assert.equal(entries.n10.actualParentId, 'ga');
  assert.equal(entries.n10.actualSiblingIndex, 0);
  assert.equal(entries.n20.actualParentId, 'gb');
  assert.equal(entries.ga.nestedElsewhereCount, 1);
  assert.equal(entries.gb.nestedElsewhereCount, 1);
  // Every node exactly once; scene untouched.
  assert.equal(new Set(flatIds(tree)).size, 6);
  assert.equal(JSON.stringify(s), before);
});

test('nesting off: actual hierarchy order, no instance parent', () => {
  const tree = buildOutlinerDisplayTree(scene(), { nestInstances: false });
  assert.deepEqual(flatIds(tree), ['ga', 'n10', 'other', 'gb', 'n20', 'n3']);
  const entries = flattenOutlinerDisplayTree(tree);
  assert.ok(entries.every((e) => !e.isInstanceParent && !e.instanceParentId));
  // Badge count still known for the row.
  assert.equal(entries.find((e) => e.id === 'n10').instanceCount, 3);
});

test('collapse: instance parent hides nested; group hides subtree', () => {
  const s = scene();
  assert.deepEqual(
    visibleOutlinerIds(s, [], { collapsedInstanceIds: ['n3'] }),
    ['ga', 'other', 'gb', 'n3'],
  );
  // Parent inside a collapsed group: nested instances hide with
  // it even though their actual groups are expanded.
  const grouped = scene();
  grouped.roots = ['ga', 'gb'];
  grouped.nodes.ga.children = ['n3', 'other'];
  assert.deepEqual(visibleOutlinerIds(grouped, ['ga']),
    ['ga', 'gb']);
  assert.deepEqual(visibleOutlinerIds(grouped, []),
    ['ga', 'n3', 'n10', 'n20', 'other', 'gb']);
});

test('parent deleted: next-earliest survivor becomes parent', () => {
  const s = scene();
  delete s.nodes.n3;
  s.roots = ['ga', 'gb'];
  const relations = instanceDisplayRelations(s);
  assert.deepEqual(collectInstanceParentIds(s), ['n10']);
  assert.equal(relations.parentById.get('n20'), 'n10');
  assert.deepEqual(flatIds(buildOutlinerDisplayTree(s)),
    ['ga', 'n10', 'n20', 'other', 'gb']);
});

test('unreachable parent: instances stay at actual locations', () => {
  const s = {
    roots: ['n2'],
    nodes: {
      n1: { id: 'n1', kind: 'object', meshId: 'mesh-1' }, // orphan
      n2: { id: 'n2', kind: 'object', meshId: 'mesh-1' },
    },
  };
  assert.deepEqual(collectInstanceParentIds(s), []);
  assert.deepEqual(flatIds(buildOutlinerDisplayTree(s)), ['n2']);
});

test('expand ancestors: rename reaches nested instance', () => {
  const s = scene();
  s.roots = ['ga', 'gb'];
  s.nodes.ga.children = ['n3', 'other'];
  const expanded = expandOutlinerAncestors(
    { collapsedGroupIds: ['ga', 'gb'], collapsedInstanceIds: ['n3'] },
    s,
    'n20',
  );
  // Parent's group + instance collapse open; unrelated gb stays.
  assert.deepEqual(expanded, {
    collapsedGroupIds: ['gb'],
    collapsedInstanceIds: [],
  });
  // Nesting off: only actual ancestors matter.
  assert.deepEqual(
    expandOutlinerAncestors(
      { collapsedGroupIds: ['gb'], collapsedInstanceIds: ['n3'] },
      s,
      'n20',
      { nestInstances: false },
    ),
    { collapsedGroupIds: [], collapsedInstanceIds: ['n3'] },
  );
});

test('setting: on by default, persists, legacy/junk default on', () => {
  assert.equal(DEFAULT_LAYOUT.nestInstancesInOutliner, true);
  assert.deepEqual([...DEFAULT_LAYOUT.collapsedOutlinerInstances], []);
  assert.equal(normalizeLayout({}, VIEWS).nestInstancesInOutliner, true);
  assert.equal(
    normalizeLayout({ nestInstancesInOutliner: false }, VIEWS)
      .nestInstancesInOutliner,
    false,
  );
  assert.equal(
    normalizeLayout({ nestInstancesInOutliner: 'no' }, VIEWS)
      .nestInstancesInOutliner,
    true,
  );
  assert.deepEqual(
    normalizeLayout(
      { collapsedOutlinerInstances: ['n3', 'n3', 4, ''] }, VIEWS,
    ).collapsedOutlinerInstances,
    ['n3'],
  );
  const store = new Store();
  assert.equal(store.nestInstancesInOutliner, true);
  let events = 0;
  store.addEventListener('change', ({ detail }) => {
    if (detail.kind === 'outliner') events += 1;
  });
  store.setNestInstancesInOutliner(false);
  store.setNestInstancesInOutliner(false); // no-op, no event
  assert.equal(store.nestInstancesInOutliner, false);
  assert.equal(events, 1);
});

test('menus + context menu + preferences wiring', () => {
  const store = new Store();
  const viewItems = buildMenus(menuStateFromStore(store))
    .find((menu) => menu.id === 'view').items;
  const toggle = viewItems.find((i) => i.id === 'toggle-nest-instances');
  assert.equal(toggle.label, 'Nest Instances in Outliner');
  assert.equal(toggle.kind, 'checkbox');
  assert.equal(toggle.checked, true);
  store.setNestInstancesInOutliner(false);
  assert.equal(
    buildMenus(menuStateFromStore(store))
      .find((menu) => menu.id === 'view').items
      .find((i) => i.id === 'toggle-nest-instances').checked,
    false,
  );

  const context = buildOutlinerContextMenu({
    selectionCount: 1, rootCount: 1, hasGroup: false,
    canMergeWeld: false, visibility: 'on',
    isInstanceParent: true, instancesCollapsed: false,
    hasAnyInstanceParent: true,
    anyInstancesCollapsed: false, anyInstancesExpanded: true,
  });
  const byId = Object.fromEntries(
    context.filter((i) => !i.separator).map((i) => [i.id, i]),
  );
  assert.equal(byId['toggle-collapse-instances'].label, 'Collapse Instances');
  assert.equal(byId['collapse-all-instances'].disabled, false);
  assert.equal(byId['expand-all-instances'].disabled, true);

  const prefs = source('../src/components/preferences-dialog.js');
  assert.match(prefs, /data-nest-instances/);
  assert.match(prefs, /Nest Instances Under Parent/);
  assert.match(prefs, /setNestInstancesInOutliner/);
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /toggle-nest-instances/);
  assert.match(app, /collapsedOutlinerInstances/);
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /filteredOutlinerDisplayTree/);
  assert.match(outliner, /data-nested-instance/);
  assert.match(outliner, /instance-parent-badge/);
  // Drag rows keep actual parent/index, not display parentage.
  assert.match(outliner, /data-parent="\$\{escapeHtml\(entry\.actualParentId/);
  assert.match(outliner, /data-sibling-index="\$\{entry\.actualSiblingIndex\}"/);
});

test('store integration: duplicate linked nests under original', () => {
  const store = new Store();
  const [box] = store.scene.roots;
  store.selectNodes([box]);
  store.duplicateLinkedSelected();
  const [copy] = store.selection.nodes;
  const tree = buildOutlinerDisplayTree(store.scene, {
    nestInstances: store.nestInstancesInOutliner,
  });
  const entries = flattenOutlinerDisplayTree(tree);
  const copyEntry = entries.find((e) => e.id === copy);
  assert.equal(copyEntry.instanceParentId, box);
  assert.equal(copyEntry.displayParentId, box);
  assert.equal(copyEntry.actualParentId, null); // still a root
});
