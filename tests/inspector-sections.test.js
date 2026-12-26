import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  DEFAULT_COLLAPSED_INSPECTOR_SECTIONS,
  INSPECTOR_SECTIONS,
  isInspectorSectionCollapsed,
  isInspectorSectionId,
  normalizeCollapsedInspectorSections,
  toggleInspectorSection,
} from '../src/components/inspector-sections-model.js';
import { normalizeLayout } from '../src/view/layout.js';

const source = (path) => readFileSync(
  new URL(`../${path}`, import.meta.url), 'utf8',
);
const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];

test('sections cover transform/dimensions/material/visibility/pivot/reference', () => {
  const ids = INSPECTOR_SECTIONS.map(({ id }) => id);
  for (const id of ['transform', 'dimensions', 'material',
    'visibility', 'pivot', 'reference']) {
    assert.ok(ids.includes(id), id);
    assert.ok(isInspectorSectionId(id), id);
  }
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(isInspectorSectionId('bogus'), false);
});

test('defaults: everyday sections open, pivot and mask collapsed', () => {
  assert.deepEqual(DEFAULT_COLLAPSED_INSPECTOR_SECTIONS,
    ['mask', 'pivot']);
  for (const id of ['transform', 'dimensions', 'material',
    'visibility', 'reference', 'segments', 'actions']) {
    assert.equal(
      isInspectorSectionCollapsed(undefined, id), false, id);
  }
  assert.equal(isInspectorSectionCollapsed(undefined, 'pivot'), true);
  assert.equal(isInspectorSectionCollapsed(undefined, 'mask'), true);
});

test('normalize: missing means defaults, empty means all open', () => {
  assert.deepEqual(normalizeCollapsedInspectorSections(undefined),
    ['mask', 'pivot']);
  assert.deepEqual(normalizeCollapsedInspectorSections(null),
    ['mask', 'pivot']);
  assert.deepEqual(normalizeCollapsedInspectorSections('pivot'),
    ['mask', 'pivot']);
  assert.deepEqual(normalizeCollapsedInspectorSections([]), []);
});

test('normalize: junk and duplicates drop, canonical order', () => {
  assert.deepEqual(
    normalizeCollapsedInspectorSections(
      ['pivot', 'bogus', 'transform', 'pivot', 7, null]),
    ['transform', 'pivot']);
});

test('toggle flips one section and returns a new list', () => {
  const start = normalizeCollapsedInspectorSections(undefined);
  const opened = toggleInspectorSection(start, 'pivot');
  assert.deepEqual(opened, ['mask']);
  assert.deepEqual(start, ['mask', 'pivot']); // untouched
  assert.deepEqual(toggleInspectorSection(opened, 'pivot'),
    ['mask', 'pivot']);
  assert.deepEqual(toggleInspectorSection([], 'transform'),
    ['transform']);
  // Unknown id: normalized copy, no change.
  assert.deepEqual(toggleInspectorSection(['pivot'], 'bogus'),
    ['pivot']);
});

test('layout: collapsed sections persist, legacy gets defaults', () => {
  assert.deepEqual(
    normalizeLayout(null, VIEWS).collapsedInspectorSections,
    ['mask', 'pivot']);
  assert.deepEqual(
    normalizeLayout({}, VIEWS).collapsedInspectorSections,
    ['mask', 'pivot']);
  assert.deepEqual(
    normalizeLayout(
      { collapsedInspectorSections: ['transform', 'junk'] }, VIEWS,
    ).collapsedInspectorSections,
    ['transform']);
  assert.deepEqual(
    normalizeLayout(
      { collapsedInspectorSections: [] }, VIEWS,
    ).collapsedInspectorSections,
    []);
});

test('inspector renders foldable sections, bodies kept in DOM', () => {
  const inspector = source('src/components/inspector-panel.js');
  assert.match(inspector, /inspector-sections-model\.js/);
  assert.match(inspector, /data-inspector-section-toggle/);
  assert.match(inspector, /aria-expanded="\$\{!collapsed\}"/);
  assert.match(inspector, /inspector-section-body" \$\{collapsed \? 'hidden' : ''\}/);
  assert.match(inspector, /inspector-section-change/);
  for (const id of ['transform', 'dimensions', 'material',
    'visibility', 'segments', 'reference', 'mask', 'actions',
    'pivot']) {
    assert.match(inspector, new RegExp(`section\\('${id}'`), id);
  }
});

test('modeler-app persists section collapse with the layout', () => {
  const app = source('src/components/modeler-app.js');
  assert.match(app, /collapsedSectionIds =\n\s+this\.layout\.collapsedInspectorSections/);
  assert.match(app, /inspector-section-change/);
  assert.match(app, /this\.layout\.collapsedInspectorSections =\n\s+detail\.collapsedSectionIds/);
});
