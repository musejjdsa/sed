// Unit tests for per-pane rendering modes (src/view/render-modes.js)
// and their persistence through layout normalization.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RENDER_MODES, RENDER_MODES, isRenderMode, normalizeRenderModes,
} from '../src/view/render-modes.js';
import { DEFAULT_LAYOUT, normalizeLayout } from '../src/view/layout.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];

test('defaults: Solids in the three stacked panes, Rendered in the large pane', () => {
  assert.deepEqual([...DEFAULT_RENDER_MODES],
    ['solids', 'solids', 'solids', 'rendered']);
  assert.deepEqual([...DEFAULT_LAYOUT.renderModes], [...DEFAULT_RENDER_MODES]);
  assert.deepEqual([...RENDER_MODES], ['rendered', 'solids', 'wireframe']);
});

test('isRenderMode accepts only the three modes', () => {
  for (const mode of RENDER_MODES) assert.ok(isRenderMode(mode));
  for (const junk of ['shaded', '', null, undefined, 3, {}]) {
    assert.ok(!isRenderMode(junk));
  }
});

test('normalizeRenderModes: valid choices kept, junk falls back per pane', () => {
  assert.deepEqual(
    normalizeRenderModes(['wireframe', 'rendered', 'solids', 'wireframe']),
    ['wireframe', 'rendered', 'solids', 'wireframe'],
  );
  assert.deepEqual(
    normalizeRenderModes(['wireframe', 'bogus', null, 'solids']),
    ['wireframe', 'solids', 'solids', 'solids'],
  );
  // Missing entirely (layout saved before render modes existed),
  // wrong type, and short arrays all normalize to defaults per pane.
  assert.deepEqual(normalizeRenderModes(undefined), [...DEFAULT_RENDER_MODES]);
  assert.deepEqual(normalizeRenderModes('wireframe'), [...DEFAULT_RENDER_MODES]);
  assert.deepEqual(normalizeRenderModes(['wireframe']),
    ['wireframe', 'solids', 'solids', 'rendered']);
});

test('normalizeLayout carries render modes; old layouts get defaults', () => {
  const oldLayout = {
    views: ['front', 'top', 'right', 'perspective'],
    activePane: 3,
    columnFraction: 0.5,
    rowFractions: [1 / 3, 1 / 3, 1 / 3],
    // no renderModes — saved before the feature existed
  };
  assert.deepEqual(normalizeLayout(oldLayout, VIEWS).renderModes,
    ['solids', 'solids', 'solids', 'rendered']);

  const saved = normalizeLayout({
    ...oldLayout,
    renderModes: ['wireframe', 'solids', 'rendered', 'solids'],
  }, VIEWS);
  assert.deepEqual(saved.renderModes,
    ['wireframe', 'solids', 'rendered', 'solids']);
});
