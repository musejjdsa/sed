// Regression: cleave markers survived completion + Undo because
// the SVG overlay was hidden via its `hidden` property, which
// does not reliably hide SVG elements. Clearing must set the
// attribute AND inline display:none on root, line and points.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hideCleaveOverlay, showCleaveOverlay,
} from '../src/view/cleave-overlay.js';

const fakeEl = () => ({
  attrs: new Map(),
  style: {},
  setAttribute(name, value) { this.attrs.set(name, value); },
  removeAttribute(name) { this.attrs.delete(name); },
});

test('hideCleaveOverlay clears root, line and both points', () => {
  const root = fakeEl();
  const line = fakeEl();
  const points = [fakeEl(), fakeEl()];
  hideCleaveOverlay(root, line, points);
  assert.equal(root.attrs.get('hidden'), '');
  assert.equal(root.style.display, 'none');
  assert.equal(line.style.display, 'none');
  assert.deepEqual(points.map((el) => el.style.display), ['none', 'none']);
});

test('showCleaveOverlay re-shows after a clear', () => {
  const root = fakeEl();
  hideCleaveOverlay(root, fakeEl(), [fakeEl(), fakeEl()]);
  showCleaveOverlay(root);
  assert.equal(root.attrs.has('hidden'), false);
  assert.equal(root.style.display, '');
});


test('hideCleaveOverlay also clears guide extras', () => {
  const root = fakeEl();
  const extras = [fakeEl(), fakeEl()];
  hideCleaveOverlay(root, fakeEl(), [fakeEl(), fakeEl()], extras);
  assert.deepEqual(extras.map((el) => el.style.display), ['none', 'none']);
});
