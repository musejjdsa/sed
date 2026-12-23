// Pane-header view drop-down: <view-pane> is a DOM custom element
// with no Node DOM available, so these assert the component wiring
// in source (the layout persistence format itself is covered by
// layout.test.js, unchanged by the drop-down).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(
  fileURLToPath(new URL(path, import.meta.url)), 'utf8',
);
const viewPane = read('../src/components/view-pane.js');
const css = read('../css/style.css');

test('pane header shows one view drop-down, not six view buttons', () => {
  assert.match(viewPane, /<sed-select class="pane-view-select" data-view-select aria-label="View">/);
  assert.match(viewPane, /<sed-option value="\$\{view\}">\$\{VIEW_DEFS\[view\]\.label\}<\/sed-option>/);
  assert.match(viewPane, /VIEWS\.map\(\(view\)/);
  assert.doesNotMatch(viewPane, /data-view-button/);
  assert.doesNotMatch(viewPane, /VIEW_ICONS/);
});

test('choosing a view emits pane-view-change; setViewType reflects it', () => {
  assert.match(viewPane, /viewSelect\.addEventListener\('change'/);
  assert.match(viewPane, /this\.emit\('pane-view-change', \{ view: event\.detail\.value \}\)/);
  assert.match(viewPane, /viewSelect\.value = view/);
});

test('render-mode buttons and grid toggle are unchanged', () => {
  assert.match(viewPane, /data-render-button="\$\{mode\}"/);
  assert.match(viewPane, /data-grid-button/);
  assert.match(viewPane, /pane-render-mode-change/);
  assert.match(viewPane, /pane-grid-change/);
});

test('view drop-down is compact and fixed-width in the header', () => {
  assert.match(css, /\.pane-view-select \{[^}]*--sed-select-min-width: 104px;/s);
});
