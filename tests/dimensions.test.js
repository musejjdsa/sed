// Explicit Width/Height/Depth (v1.28.0) + unit-aware length
// parsing. Starter scene: Box A / Box B, each 2x2x2.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Store } from '../src/app/store.js';
import { parseLengthToMetres, formatMetres } from '../src/model/units.js';
import { nodeBoundsWorld } from '../src/model/scene-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const boxA = (store) => Object.values(store.scene.nodes)
  .find((n) => n.name === 'Box A').id;
const boxB = (store) => Object.values(store.scene.nodes)
  .find((n) => n.name === 'Box B').id;

test('unit parser: plain metres and suffixes convert exactly', () => {
  assert.ok(close(parseLengthToMetres('2.5'), 2.5));
  assert.ok(close(parseLengthToMetres('2.5m'), 2.5));
  assert.ok(close(parseLengthToMetres('250cm'), 2.5));
  assert.ok(close(parseLengthToMetres('2500mm'), 2.5));
  assert.ok(close(parseLengthToMetres('23.75ft'), 7.239));
  assert.ok(close(parseLengthToMetres("23.75'"), 7.239));
  assert.ok(close(parseLengthToMetres('6in'), 0.1524));
  assert.ok(close(parseLengthToMetres('6"'), 0.1524));
  assert.ok(close(parseLengthToMetres(`23'9"`), 23 * 0.3048 + 9 * 0.0254));
  assert.ok(close(parseLengthToMetres('23ft 9in'), 23 * 0.3048 + 9 * 0.0254));
  assert.ok(close(parseLengthToMetres(`23' 9 1/2"`),
    23 * 0.3048 + 9.5 * 0.0254));
  assert.ok(close(parseLengthToMetres('-3ft'), -0.9144));
  assert.ok(close(parseLengthToMetres(4), 4));
  for (const bad of ['', 'abc', '12 parsecs', '1/0in', 'ft', null, NaN]) {
    assert.equal(parseLengthToMetres(bad), null, JSON.stringify(bad));
  }
  assert.equal(formatMetres(7.239), '7.239');
  assert.equal(formatMetres(0.0254), '0.0254');
  assert.equal(formatMetres(2), '2');
});

test('box resize: exact width about bbox centre, other axes unchanged', () => {
  const store = new Store();
  const id = boxA(store);
  store.selectNodes([id]);
  const before = store.selectionDimensionsWorld();
  assert.deepEqual(before.size, [2, 2, 2]);
  assert.ok(store.setSelectionDimensionAxis(0, '23.75ft'));
  const after = store.selectionDimensionsWorld();
  assert.ok(close(after.size[0], 7.239));
  assert.ok(close(after.size[1], 2));
  assert.ok(close(after.size[2], 2));
  // Anchor: bbox centre did not move on any axis.
  after.centre.forEach((c, axis) => assert.ok(close(c, before.centre[axis])));
  assert.match(store.status, /Width set to 7\.239 m \(23\.75ft\)/);
  // One undo restores the 2m box.
  store.undo();
  assert.ok(close(store.selectionDimensionsWorld().size[0], 2));
  store.redo();
  assert.ok(close(store.selectionDimensionsWorld().size[0], 7.239));
});

test('height/depth edits and plain-number metres', () => {
  const store = new Store();
  store.selectNodes([boxA(store)]);
  assert.ok(store.setSelectionDimensionAxis(1, 5));
  assert.ok(store.setSelectionDimensionAxis(2, '50cm'));
  const { size } = store.selectionDimensionsWorld();
  assert.ok(close(size[0], 2) && close(size[1], 5) && close(size[2], 0.5));
});

test('group dimensions span descendants and scale their separation', () => {
  const store = new Store();
  const a = boxA(store);
  const b = boxB(store);
  store.selectNodes([a, b]);
  store.groupSelected();
  assert.equal(store.scene.nodes[store.selection.nodes[0]].kind, 'group');
  const before = store.selectionDimensionsWorld();
  assert.ok(before.size[0] > 2, 'group wider than one box');
  const centreX = before.centre[0];
  assert.ok(store.setSelectionDimensionAxis(0, before.size[0] * 2));
  const after = store.selectionDimensionsWorld();
  assert.ok(close(after.size[0], before.size[0] * 2));
  assert.ok(close(after.centre[0], centreX));
  // Each descendant box also doubled in width (positions+geometry).
  for (const id of [a, b]) {
    const bounds = nodeBoundsWorld(store.scene, id);
    assert.ok(close(bounds.max[0] - bounds.min[0], 4));
  }
  store.undo();
  assert.ok(close(store.selectionDimensionsWorld().size[0], before.size[0]));
});

test('element dimensions: face width exact, flat axis refuses', () => {
  const store = new Store();
  const id = boxA(store);
  store.selectElements([{ kind: 'face', nodeId: id, index: 4 }]); // top
  const dims = store.selectionDimensionsWorld();
  assert.ok(close(dims.size[0], 2) && close(dims.size[1], 0));
  assert.ok(store.setSelectionDimensionAxis(0, '1ft'));
  assert.ok(close(store.selectionDimensionsWorld().size[0], 0.3048));
  const snapshot = JSON.stringify(store.scene);
  assert.equal(store.setSelectionDimensionAxis(1, 3), false);
  assert.match(store.status, /Height not set: current height is 0/);
  assert.equal(JSON.stringify(store.scene), snapshot);
});

test('invalid / zero / negative refuse, scene and history untouched', () => {
  const store = new Store();
  store.selectNodes([boxA(store)]);
  const snapshot = JSON.stringify(store.scene);
  const undoDepth = store.undoStack.length;
  for (const bad of ['abc', '', '0', '0ft', '-2m', -1]) {
    assert.equal(store.setSelectionDimensionAxis(0, bad), false,
      JSON.stringify(bad));
    assert.match(store.status, /Width not set:/);
  }
  assert.equal(JSON.stringify(store.scene), snapshot);
  assert.equal(store.undoStack.length, undoDepth);
  const refused = store.diagnostics
    .filter((d) => d.action === 'Set dimension' && d.outcome === 'refused');
  assert.equal(refused.length, 6);
});

test('no-op dimension adds no undo step', () => {
  const store = new Store();
  store.selectNodes([boxA(store)]);
  const undoDepth = store.undoStack.length;
  assert.ok(store.setSelectionDimensionAxis(0, '2m'));
  assert.equal(store.undoStack.length, undoDepth);
});
