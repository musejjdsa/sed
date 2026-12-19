// Selected / hover / unselected element appearance (v1.10.0).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ACCENT, DARK_EDGE, HOVER, RENDER_ORDER, SELECTED_HOVER,
  WIREFRAME_EDGE, edgeOnHoverStyle, elementStyle,
  elementVisualState, objectEdgeColor, overlayDepthSettings,
} from '../src/view/highlight.js';

test('elementVisualState: selection wins over hover', () => {
  assert.equal(elementVisualState(false, false), 'unselected');
  assert.equal(elementVisualState(false, true), 'hover');
  assert.equal(elementVisualState(true, false), 'selected');
  assert.equal(elementVisualState(true, true), 'selected-hover');
});

test('vertex: pale hover dot, larger ringed accent selected dot', () => {
  const base = elementStyle('vertex', 'unselected');
  const hover = elementStyle('vertex', 'hover');
  const selected = elementStyle('vertex', 'selected');
  const both = elementStyle('vertex', 'selected-hover');
  assert.equal(hover.color, HOVER);
  assert.equal(selected.color, ACCENT);
  assert.equal(both.color, SELECTED_HOVER);
  assert.ok(selected.size > hover.size && hover.size > base.size);
  assert.equal(selected.ring, true);
  assert.equal(both.ring, true);
  assert.equal(hover.ring, false);
  assert.equal(base.ring, false);
});

test('edge: pale hover line, accent selected line with endpoint dots', () => {
  assert.equal(elementStyle('edge', 'unselected').color, null);
  const hover = elementStyle('edge', 'hover');
  const selected = elementStyle('edge', 'selected');
  assert.equal(hover.color, HOVER);
  assert.equal(hover.endpointDots, false);
  assert.equal(selected.color, ACCENT);
  assert.equal(selected.endpointDots, true);
  assert.equal(elementStyle('edge', 'selected-hover').color, SELECTED_HOVER);
  assert.equal(elementStyle('edge', 'selected-hover').endpointDots, true);
});

test('face: pale hover fill, stronger accent selected fill + outline', () => {
  const hover = elementStyle('face', 'hover');
  const selected = elementStyle('face', 'selected');
  assert.equal(hover.color, HOVER);
  assert.equal(hover.outline, false);
  assert.equal(selected.color, ACCENT);
  assert.equal(selected.outline, true);
  assert.ok(selected.opacity > hover.opacity);
  assert.ok(elementStyle('face', 'selected-hover').opacity > selected.opacity);
});

test('edge-on hover stays in the hover family, below selected', () => {
  const style = edgeOnHoverStyle();
  assert.equal(style.color, HOVER);
  assert.equal(style.outline, true);
  assert.ok(style.opacity > elementStyle('face', 'hover').opacity);
  assert.ok(style.opacity < elementStyle('face', 'selected').opacity);
});

test('objectEdgeColor: accent reserved for selected element/object', () => {
  // Object mode: selected object edges are accent.
  assert.equal(objectEdgeColor({
    selected: true, mode: 'object', renderMode: 'rendered',
  }), ACCENT);
  // Element modes: the owner's unselected edges stay the default
  // dark colour over Rendered/Solids fills, so the one accent
  // selected edge is not lost among lit-up neighbours. Wireframe
  // has no fill and a dark viewport, so there they are subdued
  // slate — dark-on-dark made grid-aligned cubes indiscernible.
  for (const mode of ['vertex', 'edge', 'face']) {
    for (const renderMode of ['rendered', 'solids']) {
      assert.equal(objectEdgeColor({
        selected: true, mode, renderMode,
      }), DARK_EDGE);
    }
    assert.equal(objectEdgeColor({
      selected: true, mode, renderMode: 'wireframe',
    }), WIREFRAME_EDGE);
  }
  // Ghost masks keep magenta in element modes, Wireframe included;
  // unselected edges follow the same dark/slate split by render
  // mode in every mode.
  assert.equal(objectEdgeColor({
    selected: true, ghost: true, mode: 'edge', renderMode: 'solids',
  }), '#ff5fd2');
  assert.equal(objectEdgeColor({
    selected: false, ghost: true, mode: 'object', renderMode: 'wireframe',
  }), '#ff5fd2');
  for (const mode of ['object', 'vertex', 'edge', 'face']) {
    for (const renderMode of ['rendered', 'solids']) {
      assert.equal(objectEdgeColor({
        selected: false, mode, renderMode,
      }), DARK_EDGE);
    }
    assert.equal(objectEdgeColor({
      selected: false, mode, renderMode: 'wireframe',
    }), WIREFRAME_EDGE);
  }
  // A selected object in Object mode is accent even in Wireframe.
  assert.equal(objectEdgeColor({
    selected: true, mode: 'object', renderMode: 'wireframe',
  }), ACCENT);
});

test('RENDER_ORDER: object edges draw above grid, below front planes', () => {
  assert.ok(RENDER_ORDER.behindReference < RENDER_ORDER.grid);
  assert.ok(RENDER_ORDER.grid < RENDER_ORDER.modelEdges);
  assert.ok(RENDER_ORDER.normalReference < RENDER_ORDER.modelEdges);
  assert.ok(RENDER_ORDER.modelEdges < RENDER_ORDER.ghostFace);
  assert.ok(RENDER_ORDER.ghostFace < RENDER_ORDER.ghostEdges);
  assert.ok(RENDER_ORDER.modelEdges < RENDER_ORDER.frontReference);
});

test('overlay depth: highlight wins the coplanar tie, occlusion kept', () => {
  // Hover/selected edge lines redraw the model edge exactly, so
  // they must draw in the transparent pass AFTER the model edges
  // and pass at equal depth — otherwise the dark model edge
  // paints over the highlight (intermittent in Rendered
  // Perspective). Solids/Rendered keep the depth test so an
  // occluded highlight still hides; Wireframe draws on top.
  for (const renderMode of ['rendered', 'solids']) {
    const depth = overlayDepthSettings(renderMode);
    assert.equal(depth.transparent, true);
    assert.equal(depth.depthWrite, false);
    assert.equal(depth.depthTest, true, `${renderMode}: occlusion preserved`);
    assert.equal(depth.depthFunc, 'less-equal');
  }
  const wireframe = overlayDepthSettings('wireframe');
  assert.equal(wireframe.depthTest, false, 'wireframe: on top');
  assert.equal(wireframe.transparent, true);
  assert.equal(wireframe.depthFunc, 'less-equal');
  assert.ok(RENDER_ORDER.elementHighlight > RENDER_ORDER.modelEdges);
  assert.ok(RENDER_ORDER.elementHighlight > RENDER_ORDER.ghostEdges);
  assert.ok(RENDER_ORDER.elementHighlight > RENDER_ORDER.frontReference);
  assert.ok(RENDER_ORDER.faceHighlight < RENDER_ORDER.elementHighlight);
  assert.ok(RENDER_ORDER.elementDots > RENDER_ORDER.elementHighlight);
});
