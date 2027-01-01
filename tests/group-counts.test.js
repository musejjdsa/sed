// Group member counts: pure count model (nested groups,
// references, empty, corrupt cycles), badge/breakdown wording,
// and outliner/inspector wiring.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import {
  formatGroupCountBadge, formatGroupCountBreakdown, groupCounts,
} from '../src/model/group-counts.js';

const scene = () => ({
  nodes: {
    g1: { id: 'g1', kind: 'group', name: 'Mats', children: ['o1', 'g2', 'r1'] },
    o1: { id: 'o1', kind: 'object', name: 'Mat 1' },
    g2: { id: 'g2', kind: 'group', name: 'Square', children: ['o2', 'o3', 'g3'] },
    o2: { id: 'o2', kind: 'object', name: 'Mat 2' },
    o3: { id: 'o3', kind: 'object', name: 'Mat 3' },
    g3: { id: 'g3', kind: 'group', name: 'Inner', children: ['o4'] },
    o4: { id: 'o4', kind: 'object', name: 'Mat 4' },
    r1: { id: 'r1', kind: 'reference', name: 'Plan' },
    empty: { id: 'empty', kind: 'group', name: 'Empty', children: [] },
  },
});

test('counts descendant objects, subgroups and references', () => {
  assert.deepEqual(groupCounts(scene(), 'g1'), {
    directChildren: 3,
    directObjects: 1,
    directGroups: 1,
    directReferences: 1,
    directFigures: 0,
    totalObjects: 4,
    totalGroups: 2,
    totalReferences: 1,
    totalFigures: 0,
    totalDescendants: 7,
  });
  assert.equal(groupCounts(scene(), 'g2').totalObjects, 3);
  assert.equal(groupCounts(scene(), 'empty').totalObjects, 0);
});

test('non-groups and missing ids have no counts', () => {
  assert.equal(groupCounts(scene(), 'o1'), null);
  assert.equal(groupCounts(scene(), 'nope'), null);
  assert.equal(groupCounts(null, 'g1'), null);
});

test('corrupt cyclic hierarchy counts each node once', () => {
  const s = scene();
  s.nodes.g3.children.push('g1', 'o2', 'missing');
  const counts = groupCounts(s, 'g1');
  assert.equal(counts.totalObjects, 4);
  assert.equal(counts.totalGroups, 2);
});

test('badge and breakdown wording', () => {
  const counts = groupCounts(scene(), 'g1');
  assert.equal(formatGroupCountBadge(counts), '4 objects');
  assert.equal(
    formatGroupCountBreakdown(counts),
    '4 objects in 2 subgroups 1 reference plane'
      + ' · 3 direct children (1 object, 1 group, 1 reference plane)',
  );
  const single = groupCounts({
    nodes: {
      g: { id: 'g', kind: 'group', children: ['o'] },
      o: { id: 'o', kind: 'object' },
    },
  }, 'g');
  assert.equal(formatGroupCountBadge(single), '1 object');
  assert.equal(
    formatGroupCountBreakdown(single), '1 object · 1 direct child',
  );
  const empty = groupCounts(scene(), 'empty');
  assert.equal(formatGroupCountBadge(empty), '0 objects');
  assert.equal(formatGroupCountBreakdown(empty), '0 objects · empty');
  assert.equal(formatGroupCountBadge(null), '');
  assert.equal(formatGroupCountBreakdown(null), '');
});

test('outliner badge + hover and inspector header are wired', () => {
  const outliner = fs.readFileSync(
    new URL('../src/components/scene-outliner.js', import.meta.url), 'utf8',
  );
  assert.match(outliner, /group-count-badge/);
  assert.match(outliner, /formatGroupCountBadge\(counts\)/);
  assert.match(outliner, /formatGroupCountBreakdown\(counts\)/);
  const inspector = fs.readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8',
  );
  assert.match(inspector, /Contains \$\{escapeHtml\(formatGroupCountBreakdown/);
  const css = fs.readFileSync(
    new URL('../css/style.css', import.meta.url), 'utf8',
  );
  assert.match(css, /\.group-count-badge/);
});
