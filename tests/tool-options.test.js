// Contextual tool options bar (v1.49.0, UX queue item 2):
// pure model contexts/precedence/selection summary, store
// snapshot extraction, and source wiring (bar under the header,
// grid + face controls moved, not duplicated).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildToolOptions, selectionSummary, toolOptionsStateFromStore,
} from '../src/components/tool-options-model.js';
import { Store } from '../src/app/store.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const state = (patch = {}) => ({
  mode: 'object',
  gizmoMode: null,
  view: 'perspective',
  grid: { cell: 1, snap: true, show: true },
  extrudeDistance: 1,
  insetDistance: 0.25,
  insetArmed: null,
  cleaveArmed: false,
  cleaveHasPoint: false,
  pivotEnabled: false,
  selection: { nodes: [], elements: [], hasFace: false, faceCount: 0 },
  ...patch,
});

const ids = (options) => options.items.map((item) => item.id);
const byId = (options, id) => [...options.items, ...options.grid]
  .find((item) => item.id === id);

test('selection summary: none, named single, counts, mixed', () => {
  assert.equal(selectionSummary({ nodes: [], elements: [] }), 'No selection');
  assert.equal(selectionSummary({
    nodes: [{ id: 'n1', name: 'Box' }], elements: [],
  }), 'Box');
  assert.equal(selectionSummary({
    nodes: [{}, {}, {}], elements: [],
  }), '3 objects');
  assert.equal(selectionSummary({
    nodes: [], elements: [{ kind: 'face' }, { kind: 'face' }],
  }), '2 faces');
  assert.equal(selectionSummary({
    nodes: [], elements: [{ kind: 'vertex' }],
  }), '1 vertex');
  assert.equal(selectionSummary({
    nodes: [], elements: [
      { kind: 'vertex' }, { kind: 'vertex' }, { kind: 'edge' },
    ],
  }), '2 vertices · 1 edge');
  assert.equal(selectionSummary({
    nodes: [{}], elements: [{ kind: 'face' }, { kind: 'face' }],
  }), '1 object · 2 faces');
});

test('object mode: duplicate/group/cleave/delete enablement', () => {
  const none = buildToolOptions(state());
  assert.equal(none.context, 'mode-object');
  assert.equal(none.title, 'Object mode');
  assert.deepEqual(ids(none), ['duplicate', 'group', 'cleave', 'delete']);
  assert.ok(none.items.every((item) => item.disabled));

  const two = buildToolOptions(state({
    selection: {
      nodes: [{ name: 'A' }, { name: 'B' }],
      elements: [], hasFace: false, faceCount: 0,
    },
  }));
  assert.equal(two.summary, '2 objects');
  assert.ok(two.items.every((item) => !item.disabled));
});

test('face mode: extrude/inset distances and actions', () => {
  const options = buildToolOptions(state({
    mode: 'face',
    extrudeDistance: -0.5,
    insetDistance: 0.4,
    selection: {
      nodes: [], elements: [{ kind: 'face' }],
      hasFace: true, faceCount: 1,
    },
  }));
  assert.equal(options.title, 'Face mode');
  assert.deepEqual(ids(options), [
    'extrude-distance', 'extrude', 'inset-distance',
    'inset', 'split-face', 'cleave', 'join-faces',
  ]);
  assert.equal(byId(options, 'extrude-distance').value, -0.5);
  assert.equal(byId(options, 'inset-distance').value, 0.4);
  assert.ok(options.items
    .filter((item) => item.kind === 'button' && item.id !== 'join-faces')
    .every((item) => !item.disabled));
  // Join Faces needs 2+ faces.
  assert.equal(byId(options, 'join-faces').disabled, true);
  assert.equal(byId(options, 'join-faces').shortcut, 'J');

  // Multi-face: inset + join work, single-face ops disable.
  const multi = buildToolOptions(state({
    mode: 'face',
    selection: {
      nodes: [], elements: [{ kind: 'face' }, { kind: 'face' }],
      hasFace: false, faceCount: 2,
    },
  }));
  assert.equal(byId(multi, 'inset').disabled, false);
  assert.equal(byId(multi, 'extrude').disabled, true);
  assert.equal(byId(multi, 'split-face').disabled, true);
  assert.equal(byId(multi, 'cleave').disabled, true);
  assert.equal(byId(multi, 'join-faces').disabled, false);
});

test('vertex/edge modes: create face needs 3+, delete needs any', () => {
  for (const mode of ['vertex', 'edge']) {
    const two = buildToolOptions(state({
      mode,
      selection: {
        nodes: [], elements: [{ kind: mode }, { kind: mode }],
        hasFace: false, faceCount: 0,
      },
    }));
    assert.equal(byId(two, 'create-face').disabled, true, mode);
    assert.equal(byId(two, 'delete').disabled, false, mode);
    const three = buildToolOptions(state({
      mode,
      selection: {
        nodes: [],
        elements: [{ kind: mode }, { kind: mode }, { kind: mode }],
        hasFace: false, faceCount: 0,
      },
    }));
    assert.equal(byId(three, 'create-face').disabled, false, mode);
  }
});

test('gizmo contexts: snap hint, pivot only for rotate/scale', () => {
  const move = buildToolOptions(state({ gizmoMode: 'move' }));
  assert.equal(move.context, 'gizmo-move');
  assert.equal(move.title, 'Move gizmo');
  assert.match(byId(move, 'gizmo-snap-hint').text, /Shift aligns/);
  assert.equal(byId(move, 'pivot'), undefined);

  const rotate = buildToolOptions(state({
    gizmoMode: 'rotate', pivotEnabled: true,
  }));
  assert.match(byId(rotate, 'gizmo-snap-hint').text, /15°/);
  assert.equal(byId(rotate, 'pivot').checked, true);

  const scale = buildToolOptions(state({ gizmoMode: 'scale' }));
  assert.match(byId(scale, 'gizmo-snap-hint').text, /0\.1/);
  assert.equal(byId(scale, 'pivot').checked, false);
});

test('armed inset: amount from preview, commit/cancel', () => {
  const options = buildToolOptions(state({
    mode: 'face',
    insetArmed: { amount: 0.125 },
    insetDistance: 0.25,
  }));
  assert.equal(options.context, 'inset');
  assert.deepEqual(ids(options),
    ['inset-distance', 'commit-inset', 'cancel-inset']);
  assert.equal(byId(options, 'inset-distance').value, 0.125);
});

test('armed cleave: state text follows mode and placed point', () => {
  const face = buildToolOptions(state({
    mode: 'face', cleaveArmed: true,
  }));
  assert.equal(face.context, 'cleave');
  assert.match(byId(face, 'cleave-state').text, /Click an edge point/);
  const second = buildToolOptions(state({
    mode: 'face', cleaveArmed: true, cleaveHasPoint: true,
  }));
  assert.match(byId(second, 'cleave-state').text, /second edge point/);
  const object = buildToolOptions(state({ cleaveArmed: true }));
  assert.match(byId(object, 'cleave-state').text, /Drag a line/);
  assert.ok(byId(object, 'cancel-cleave'));
});

test('precedence: cleave > inset > gizmo > mode', () => {
  const all = {
    mode: 'face', gizmoMode: 'move',
    insetArmed: { amount: 0.1 }, cleaveArmed: true,
  };
  assert.equal(buildToolOptions(state(all)).context, 'cleave');
  assert.equal(buildToolOptions(state({ ...all, cleaveArmed: false })).context,
    'inset');
  assert.equal(buildToolOptions(state({
    ...all, cleaveArmed: false, insetArmed: null,
  })).context, 'gizmo-move');
});

test('grid group always present, mirrors store grid state', () => {
  for (const patch of [{}, { mode: 'face' }, { gizmoMode: 'move' },
    { cleaveArmed: true }]) {
    const options = buildToolOptions(state({
      ...patch, grid: { cell: 0.5, snap: false, show: false },
    }));
    assert.deepEqual(options.grid.map((item) => item.id),
      ['grid-show', 'grid-snap', 'grid-cell']);
    assert.equal(byId(options, 'grid-show').checked, false);
    assert.equal(byId(options, 'grid-snap').checked, false);
    assert.equal(byId(options, 'grid-cell').value, 0.5);
  }
  // show undefined (legacy) reads as shown, like the toolbar did.
  const legacy = buildToolOptions(state({ grid: { cell: 1, snap: true } }));
  assert.equal(byId(legacy, 'grid-show').checked, true);
});

test('snapshot from a real store tracks mode/selection/tools', () => {
  const store = new Store();
  const [firstId] = Object.keys(store.scene.nodes);
  store.selectNodes([firstId]);
  let options = buildToolOptions(toolOptionsStateFromStore(store));
  assert.equal(options.summary, store.scene.nodes[firstId].name);
  assert.equal(byId(options, 'duplicate').disabled, false);
  assert.equal(byId(options, 'group').disabled, true);

  store.setMode('face');
  store.setExtrudeDistance(2.5);
  options = buildToolOptions(toolOptionsStateFromStore(store));
  assert.equal(options.context, 'mode-face');
  assert.equal(byId(options, 'extrude-distance').value, 2.5);

  store.setGizmoMode('rotate');
  options = buildToolOptions(toolOptionsStateFromStore(store));
  assert.equal(options.context, 'gizmo-rotate');
});

test('wiring: bar under header, controls moved not duplicated', () => {
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /<\/header>\s*<tool-options-bar><\/tool-options-bar>/);
  assert.match(app, /'tool-options-bar'/);
  const register = source('../src/components/register.js');
  assert.match(register, /'tool-options-bar': ToolOptionsBar/);

  // Grid controls left the top toolbar; face ops left the sidebar.
  const toolbar = source('../src/components/view-toolbar.js');
  assert.doesNotMatch(toolbar, /data-grid-|grid-popover/);
  const panel = source('../src/components/tool-panel.js');
  assert.doesNotMatch(panel, /data-extrude|data-inset|data-action=/);

  // The bar wires every model item id to an existing store action.
  const bar = source('../src/components/tool-options-bar.js');
  for (const action of [
    'extrudeSelectedFace', 'armInset', 'commitInset', 'cancelInset',
    'splitSelectedFace', 'toggleCleave', 'disarmCleave',
    'createFaceFromSelection', 'duplicateSelected', 'groupSelected',
    'deleteSelected', 'togglePivot', 'setGrid',
    'setExtrudeDistance', 'setInsetDistance',
  ]) {
    assert.match(bar, new RegExp(`store\\.${action}\\b`), action);
  }
  assert.match(bar, /gridSettingsFormHtml/);
  assert.match(bar, /wireGridSettingsForm/);
});
