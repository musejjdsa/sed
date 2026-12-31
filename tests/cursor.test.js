// Hover pre-highlight + cursor affordances (v1.52.0, UX 5/8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { cursorFor } from '../src/view/cursor.js';
import {
  HOVER, SELECTED_HOVER, objectHoverStyle,
} from '../src/view/highlight.js';

test('cursor: armed tools name themselves', () => {
  assert.equal(cursorFor({ cleaveArmed: true }), 'crosshair');
  assert.equal(cursorFor({ insetArmed: true }), 'ew-resize');
  assert.equal(cursorFor({ cleaveArmed: true, hoverKind: 'face' }), 'crosshair');
});

test('cursor: hover is grab in every mode, empty space default', () => {
  for (const hoverKind of ['vertex', 'edge', 'face', 'object']) {
    assert.equal(cursorFor({ hoverKind }), 'grab');
  }
  assert.equal(cursorFor({}), 'default');
  assert.equal(cursorFor(), 'default');
});

test('cursor: pivot, face arrow and gizmo handles', () => {
  assert.equal(cursorFor({ overPivot: true }), 'grab');
  assert.equal(cursorFor({ overFaceArrow: true }), 'grab');
  assert.equal(cursorFor({ overGizmoHandle: true, gizmoMode: 'move' }), 'grab');
  assert.equal(cursorFor({ overGizmoHandle: true, gizmoMode: 'rotate' }), 'grab');
  assert.equal(
    cursorFor({ overGizmoHandle: true, gizmoMode: 'scale' }), 'nwse-resize',
  );
});

test('cursor: Space arms pan with grab before the drag', () => {
  assert.equal(cursorFor({ spaceDown: true }), 'grab');
});

test('cursor: active drag wins over everything', () => {
  for (const dragType of ['pan', 'orbit', 'object', 'element', 'gizmo',
    'pivot', 'face-arrow']) {
    assert.equal(
      cursorFor({ dragType, cleaveArmed: true, hoverKind: 'face' }),
      'grabbing',
    );
  }
  assert.equal(cursorFor({ dragType: 'marquee' }), 'crosshair');
  assert.equal(cursorFor({ dragType: 'cleave' }), 'crosshair');
});

test('object hover style: pale, brightened when selected', () => {
  assert.equal(objectHoverStyle(false).color, HOVER);
  assert.equal(objectHoverStyle(true).color, SELECTED_HOVER);
});

test('wiring: controller pre-highlights whole items, one cursor site', () => {
  const controller = readFileSync(
    new URL('../src/app/controller.js', import.meta.url), 'utf8',
  );
  // Hover is published for object/reference hits too, not just
  // elements (group preview plain, drilled item with Ctrl).
  assert.match(controller, /this\.view\.setHover\(hoverHitForPick\(hit, \{/);
  assert.doesNotMatch(
    controller, /setHover\(hit && hit\.kind !== 'object'/,
  );
  // Every cursor decision goes through the pure model.
  assert.equal(controller.match(/style\.cursor/g).length, 1);
  assert.match(controller, /cursorFor\(/);
  const view = readFileSync(
    new URL('../src/view/three-view.js', import.meta.url), 'utf8',
  );
  assert.match(view, /objectHoverStyle\(/);
  assert.match(view, /this\.hover\?\.kind === 'object'/);
});
