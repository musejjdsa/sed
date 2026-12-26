// Tri-state visibility (v1.31.0): outliner eye On -> Ghost ->
// Off, group-effective combination, legacy visible migration,
// export/import/autosave persistence, picking exclusion, and
// Appearance ghost-presentation preferences.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createScene, addBox, addReference, groupNodes, serializeScene,
  deserializeScene, activeVertexObjectIds, sceneBoundsWorld,
  selectionBoundsWorld,
} from '../src/model/scene-model.js';
import {
  combineVisibility, effectiveVisibility, nextVisibility,
  normalizeVisibility, nodeVisibility, setNodeVisibility,
} from '../src/model/visibility.js';
import { isReferencePickable } from '../src/model/reference.js';
import {
  DEFAULT_GHOST_SETTINGS, normalizeGhostSettings,
} from '../src/view/ghost-settings.js';
import { normalizeLayout } from '../src/view/layout.js';
import { Store } from '../src/app/store.js';
import {
  encodeAutosave, loadAutosave, AUTOSAVE_KEY,
} from '../src/app/autosave.js';

const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('cycle: on -> ghost -> off -> on, junk starts from on', () => {
  assert.equal(nextVisibility('on'), 'ghost');
  assert.equal(nextVisibility('ghost'), 'off');
  assert.equal(nextVisibility('off'), 'on');
  assert.equal(nextVisibility('bogus'), 'ghost');
  assert.equal(nextVisibility(undefined), 'ghost');
});

test('normalize: tri-state wins, legacy boolean migrates/toggles', () => {
  assert.equal(normalizeVisibility('ghost', true), 'ghost');
  assert.equal(normalizeVisibility('off', false), 'off');
  assert.equal(normalizeVisibility(undefined, false), 'off');
  assert.equal(normalizeVisibility(undefined, true), 'on');
  assert.equal(normalizeVisibility(undefined, undefined), 'on');
  assert.equal(normalizeVisibility('bogus', false), 'off');
  // Contradicting boolean is a legacy toggle and wins.
  assert.equal(normalizeVisibility('ghost', false), 'off');
  assert.equal(normalizeVisibility('off', true), 'on');
  const node = {};
  setNodeVisibility(node, 'ghost');
  assert.deepEqual(node, { visibility: 'ghost', visible: true });
  setNodeVisibility(node, 'off');
  assert.deepEqual(node, { visibility: 'off', visible: false });
});

test('combine: most restrictive wins', () => {
  assert.equal(combineVisibility('on', 'on'), 'on');
  assert.equal(combineVisibility('on', 'ghost'), 'ghost');
  assert.equal(combineVisibility('ghost', 'on'), 'ghost');
  assert.equal(combineVisibility('ghost', 'off'), 'off');
  assert.equal(combineVisibility('off', 'ghost'), 'off');
});

test('store cycle: undoable, selection kept, status + diagnostic', () => {
  const store = new Store();
  const [box] = store.scene.roots;
  store.selectNodes([box]);
  assert.equal(store.cycleVisibility(box), 'ghost');
  assert.equal(nodeVisibility(store.scene.nodes[box]), 'ghost');
  assert.equal(store.scene.nodes[box].visible, true);
  assert.deepEqual(store.selection.nodes, [box]);
  assert.match(store.status, /visibility Ghost/);
  assert.equal(store.cycleVisibility(box), 'off');
  assert.equal(store.scene.nodes[box].visible, false);
  assert.equal(store.cycleVisibility(box), 'on');
  store.undo();
  assert.equal(nodeVisibility(store.scene.nodes[box]), 'off');
  store.redo();
  assert.equal(nodeVisibility(store.scene.nodes[box]), 'on');
  assert.ok(store.diagnostics.some((d) => d.action === 'Visibility'));
  assert.equal(store.cycleVisibility('missing'), null);
});

test('group effective: off hides subtree, ghost ghosts On, child Off stays', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-3, 1, 0] });
  const b = addBox(scene, { position: [0, 1, 0] });
  const c = addBox(scene, { position: [3, 1, 0] });
  const inner = groupNodes(scene, [a, b]);
  const outer = groupNodes(scene, [inner, c]);
  setNodeVisibility(scene.nodes[b], 'off');
  setNodeVisibility(scene.nodes[inner], 'ghost');
  assert.equal(effectiveVisibility(scene, a), 'ghost'); // On under Ghost
  assert.equal(effectiveVisibility(scene, b), 'off'); // own Off stays
  assert.equal(effectiveVisibility(scene, c), 'on');
  assert.equal(effectiveVisibility(scene, inner), 'ghost');
  setNodeVisibility(scene.nodes[outer], 'off');
  assert.equal(effectiveVisibility(scene, a), 'off');
  assert.equal(effectiveVisibility(scene, inner), 'off');
  assert.equal(effectiveVisibility(scene, c), 'off');
  // Own states untouched by ancestors: restoring outer restores all.
  setNodeVisibility(scene.nodes[outer], 'on');
  assert.equal(effectiveVisibility(scene, a), 'ghost');
  assert.equal(nodeVisibility(scene.nodes[a]), 'on');
  assert.equal(effectiveVisibility(scene, 'missing'), 'off');
});

test('migration + persistence: legacy visible, ghost export/import/autosave', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const b = addBox(scene, { position: [2, 1, 0] });
  const ref = addReference(scene, { image: '' });
  const group = groupNodes(scene, [a, b]);
  // Simulate a legacy scene: no tri-state, boolean only.
  for (const node of Object.values(scene.nodes)) delete node.visibility;
  scene.nodes[a].visible = false;
  scene.nodes[ref].visible = false;
  scene.nodes[group].visible = true;
  const migrated = deserializeScene(serializeScene(scene));
  assert.equal(nodeVisibility(migrated.nodes[a]), 'off');
  assert.equal(nodeVisibility(migrated.nodes[b]), 'on');
  assert.equal(nodeVisibility(migrated.nodes[ref]), 'off');
  assert.equal(nodeVisibility(migrated.nodes[group]), 'on');

  setNodeVisibility(migrated.nodes[b], 'ghost');
  setNodeVisibility(migrated.nodes[group], 'ghost');
  const exported = JSON.parse(serializeScene(migrated));
  assert.equal(exported.nodes[b].visibility, 'ghost');
  assert.equal(exported.nodes[b].visible, true);
  const restored = deserializeScene(JSON.stringify(exported));
  assert.equal(nodeVisibility(restored.nodes[b]), 'ghost');
  assert.equal(effectiveVisibility(restored, a), 'off');

  const storage = new Map();
  storage.set(AUTOSAVE_KEY, encodeAutosave(serializeScene(restored)));
  const loaded = loadAutosave({
    getItem: (key) => storage.get(key) ?? null,
  });
  assert.equal(loaded.status, 'ok');
  assert.equal(nodeVisibility(loaded.scene.nodes[group]), 'ghost');
});

test('picking: ghost/off excluded from vertex-active, reference, bounds, arrow', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-4, 1, 0] });
  const b = addBox(scene, { position: [4, 1, 0] });
  const ref = addReference(scene, { image: '' });
  setNodeVisibility(scene.nodes[a], 'ghost');
  assert.deepEqual(
    activeVertexObjectIds(scene, { nodes: [a, b] }), [b],
  );
  assert.equal(isReferencePickable(scene.nodes[ref], {}), true);
  setNodeVisibility(scene.nodes[ref], 'ghost');
  assert.equal(isReferencePickable(scene.nodes[ref], {}), false);
  setNodeVisibility(scene.nodes[ref], 'on');
  assert.equal(
    isReferencePickable(scene.nodes[ref], { visibility: 'off' }), false,
  );
  // Scene bounds ignore Ghost/Off; explicit selection still frames.
  const bounds = sceneBoundsWorld(scene);
  assert.equal(bounds.min[0], -2); // On reference (x -2..2), not ghost Box A
  assert.equal(bounds.max[0], 5); // Box B
  const selected = selectionBoundsWorld(scene, { nodes: [a], elements: [] });
  assert.equal(selected.min[0], -5);
  assert.equal(selected.max[0], -3);

  const store = new Store();
  const [box] = store.scene.roots;
  store.mode = 'face';
  store.selection = {
    nodes: [box],
    elements: [{ kind: 'face', nodeId: box, index: 0 }],
    vertex: null, edge: null, face: { nodeId: box, index: 0 },
  };
  assert.ok(store.faceArrowInfo());
  store.setVisibility(box, 'ghost');
  assert.equal(store.faceArrowInfo(), null);
});

test('ghost settings: defaults, clamp, junk fallback, persist + reset', () => {
  assert.deepEqual(normalizeGhostSettings(null), { ...DEFAULT_GHOST_SETTINGS });
  const out = normalizeGhostSettings({
    opacity: 7, color: '#AABBCC', outlineOnly: 'yes', edgeOpacity: -2,
  });
  assert.deepEqual(out, {
    opacity: 1, color: '#aabbcc', outlineOnly: false, edgeOpacity: 0,
  });
  assert.equal(normalizeGhostSettings({ color: 'red' }).color,
    DEFAULT_GHOST_SETTINGS.color);
  assert.equal(normalizeGhostSettings({ opacity: Number.NaN }).opacity,
    DEFAULT_GHOST_SETTINGS.opacity);

  const store = new Store();
  store.setGhostSettings({
    opacity: 0.3, color: '#112233', outlineOnly: true, edgeOpacity: 0.8,
  });
  const restored = normalizeLayout(
    { ghostSettings: store.ghostSettings }, VIEWS,
  );
  assert.deepEqual(restored.ghostSettings, store.ghostSettings);
  // Legacy layout without ghost settings gets defaults.
  assert.deepEqual(
    normalizeLayout({}, VIEWS).ghostSettings,
    { ...DEFAULT_GHOST_SETTINGS },
  );
  store.resetGhostSettings();
  assert.deepEqual(store.ghostSettings, { ...DEFAULT_GHOST_SETTINGS });
});

test('wiring: outliner eye every row, appearance prefs, ghost render path', () => {
  const outliner = source('../src/components/scene-outliner.js');
  assert.match(outliner, /data-visibility=/);
  assert.match(outliner, /EYE_GHOST_ICON/);
  assert.match(outliner, /cycleVisibility/);
  assert.match(outliner, /data-effective-visibility/);
  const prefs = source('../src/components/preferences-dialog.js');
  assert.match(prefs, /data-ghost-range="opacity"/);
  assert.match(prefs, /data-ghost-color/);
  assert.match(prefs, /data-ghost-outline-only/);
  assert.match(prefs, /data-ghost-range="edgeOpacity"/);
  const view = source('../src/view/three-view.js');
  // Ghost kept out of pick meshes, depthWrite off, display-On
  // picking (effective visibility, isolation-overridden).
  assert.match(view, /visibilityGhost/);
  assert.match(view, /displayVisibility\(id\) === 'on'/);
  assert.match(view, /depthWrite: false/);
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /data-visibility/);
  assert.doesNotMatch(inspector, /data-ref-visible/);
});
