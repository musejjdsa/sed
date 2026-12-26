// Reference crop + number-input scrub (v1.37.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  appliedCropFields, cropSourceRect, normalizeCrop, referenceCorners,
  referenceDisplaySize, referenceUV,
} from '../src/model/reference.js';
import {
  serializeScene, deserializeScene,
} from '../src/model/scene-model.js';
import { Store } from '../src/app/store.js';
import {
  arrowStep, clampToRange, scrubValue, wheelNotches, wheelStep,
} from '../src/components/controls/number-scrub.js';

const node = (patch = {}) => ({
  kind: 'reference', width: 4, aspect: 2, flipH: false, flipV: false,
  bakedPosition: [0, 0, 0], bakedRotationDeg: [0, 0, 0], crop: null,
  ...patch,
});
const CROP = { left: 0.25, top: 0.1, right: 0.75, bottom: 0.6 };

test('crop normalize: full/invalid -> null, clamps, min size', () => {
  assert.equal(normalizeCrop(null), null);
  assert.equal(normalizeCrop({ left: 0, top: 0, right: 1, bottom: 1 }), null);
  assert.equal(normalizeCrop({ left: 'x' }), null);
  const clamped = normalizeCrop({ left: -1, top: 0.2, right: 2, bottom: 0.8 });
  assert.deepEqual(clamped, { left: 0, top: 0.2, right: 1, bottom: 0.8 });
  const tiny = normalizeCrop({ left: 0.5, top: 0.5, right: 0.5, bottom: 0.5 });
  assert.ok(tiny.right - tiny.left >= 0.01);
});

test('crop display size/offset: plane shrinks to sub-rectangle in place', () => {
  const display = referenceDisplaySize(node({ crop: CROP }));
  assert.equal(display.width, 2); // 4 * 0.5
  assert.equal(display.height, 1); // 2 * 0.5
  assert.equal(display.offsetX, 0);
  assert.ok(Math.abs(display.offsetY - 0.3) < 1e-9); // centre above middle
  const corners = referenceCorners(node({ crop: CROP }));
  assert.ok(Math.abs(corners[0][1] + 0.2) < 1e-9);
  assert.ok(Math.abs(corners[2][1] - 0.8) < 1e-9);
});

test('crop UV honours flips', () => {
  assert.deepEqual(referenceUV(node({ crop: CROP }), 0, 0), [0.25, 0.4]);
  assert.deepEqual(referenceUV(node({ crop: CROP }), 1, 1), [0.75, 0.9]);
  assert.deepEqual(
    referenceUV(node({ crop: CROP, flipH: true, flipV: true }), 0, 0),
    [0.75, 0.6],
  );
  assert.deepEqual(referenceUV(node(), 0.3, 0.7), [0.3, 0.7]);
});

test('crop source rect maps display through flips to pixels', () => {
  assert.deepEqual(cropSourceRect(CROP, false, false, 800, 400),
    { x: 200, y: 40, width: 400, height: 200 });
  assert.deepEqual(cropSourceRect(CROP, true, true, 800, 400),
    { x: 200, y: 160, width: 400, height: 200 });
});

test('apply crop fields: appearance identical, crop cleared', () => {
  const before = node({ crop: CROP, bakedPosition: [1, 2, 3] });
  const fields = appliedCropFields(before, 2);
  const after = node({ ...before, ...fields });
  assert.equal(after.crop, null);
  assert.equal(after.width, 2);
  referenceCorners(after).forEach((corner, i) => {
    corner.forEach((value, axis) => assert.ok(
      Math.abs(value - referenceCorners(before)[i][axis]) < 1e-9));
  });
});

test('store crop: set/reset/apply, refusal, one undo, persistence', () => {
  const store = new Store();
  const id = store.addReferencePlane({ image: 'data:image/png;base64,x', aspect: 2 });
  assert.equal(store.resetReferenceCrop(id), false); // nothing to reset
  assert.equal(store.applyReferenceCrop(id, { image: 'data:x', aspect: 1 }), false);
  store.setReferenceCrop(id, CROP);
  assert.deepEqual(store.scene.nodes[id].crop, CROP);
  // Pending crop survives export/import (autosave uses same path).
  const restored = deserializeScene(serializeScene(store.scene));
  assert.deepEqual(restored.nodes[id].crop, CROP);
  assert.equal(store.applyReferenceCrop(id,
    { image: 'data:image/png;base64,y', aspect: 2 }), true);
  assert.equal(store.scene.nodes[id].crop, null);
  assert.equal(store.scene.nodes[id].image, 'data:image/png;base64,y');
  store.undo(); // one step back to pending crop + old image
  assert.deepEqual(store.scene.nodes[id].crop, CROP);
  assert.equal(store.resetReferenceCrop(id), true);
  assert.equal(store.scene.nodes[id].crop, null);
});

test('scrub math: arrows 1m/10m metre, step/10x other', () => {
  assert.equal(arrowStep({ metre: true }), 1);
  assert.equal(arrowStep({ metre: true, shift: true }), 10);
  assert.equal(arrowStep({ step: 5 }), 5);
  assert.equal(arrowStep({ step: 5, shift: true }), 50);
  assert.equal(wheelStep({ metre: true }), 0.1);
  assert.equal(wheelStep({ metre: true, shift: true }), 1);
  assert.equal(scrubValue(2, 100, { metre: true }), 3);
  assert.equal(scrubValue(2, 10, { metre: true, shift: true }), 3);
  assert.equal(clampToRange(5, 0, 3), 3);
});

test('wheel notches accumulate, up is positive', () => {
  let acc = 0;
  ({ remainder: acc } = wheelNotches(acc, -20));
  const result = wheelNotches(acc, -30);
  assert.equal(result.notches, 1);
  assert.equal(wheelNotches(0, 100).notches, -2);
});

test('wiring: wheel non-passive, scrub escape, crop buttons gated', () => {
  const input = readFileSync(
    new URL('../src/components/controls/sed-input.js', import.meta.url), 'utf8');
  assert.match(input, /passive: false/);
  assert.match(input, /preventDefault\(\)/);
  assert.match(input, /Escape.*scrubbing|scrubbing.*Escape/s);
  assert.match(input, /unit.*=== 'm'/);
  const inspector = readFileSync(
    new URL('../src/components/inspector-panel.js', import.meta.url), 'utf8');
  assert.match(inspector, /data-crop-apply \$\{crop \? '' : 'disabled'\}/);
  assert.match(inspector, /data-crop-reset \$\{crop \? '' : 'disabled'\}/);
  assert.match(inspector, /unit="m"/);
});
