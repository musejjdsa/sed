// Empty-scene starter prompt (UX 8/8): pure model + wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMPTY_STATE_ACTIONS, emptyStateFor, isSceneEmpty,
} from '../src/components/empty-state-model.js';
import { createScene, addBox, createStarterScene } from '../src/model/scene-model.js';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('empty scene prompts in Perspective with the three starters', () => {
  const prompt = emptyStateFor({ scene: createScene(), viewType: 'perspective' });
  assert.equal(prompt.heading, 'Empty scene');
  assert.deepEqual(
    prompt.actions.map((a) => a.id),
    ['add-box', 'import-scene', 'add-reference'],
  );
  assert.deepEqual(
    prompt.actions.map((a) => a.label),
    ['Add Box', 'Import', 'Reference Image'],
  );
  assert.equal(prompt.actions[0].hint, 'B');
});

test('ortho panes never prompt, even when empty', () => {
  for (const viewType of ['front', 'right', 'rear', 'left', 'top']) {
    assert.equal(emptyStateFor({ scene: createScene(), viewType }), null);
  }
});

test('any object or reference plane hides the prompt', () => {
  const withBox = createScene();
  addBox(withBox, {});
  assert.equal(isSceneEmpty(withBox), false);
  assert.equal(emptyStateFor({ scene: withBox, viewType: 'perspective' }), null);
  assert.equal(isSceneEmpty(createStarterScene()), false);

  const withReference = createScene();
  withReference.nodes.n1 = { id: 'n1', kind: 'reference' };
  assert.equal(isSceneEmpty(withReference), false);
});

test('empty groups alone still count as an empty scene', () => {
  const scene = createScene();
  scene.nodes.g1 = { id: 'g1', kind: 'group', children: ['g2'] };
  scene.nodes.g2 = { id: 'g2', kind: 'group', children: [] };
  assert.equal(isSceneEmpty(scene), true);
  assert.ok(emptyStateFor({ scene, viewType: 'perspective' }));
});

test('missing/junk scenes read as empty, junk nodes ignored', () => {
  assert.equal(isSceneEmpty(null), true);
  assert.equal(isSceneEmpty(undefined), true);
  assert.equal(isSceneEmpty({}), true);
  assert.equal(isSceneEmpty({ nodes: { x: null, y: {} } }), true);
  assert.equal(emptyStateFor(), null); // no view type
  assert.equal(emptyStateFor({ viewType: 'perspective' }).heading, 'Empty scene');
});

test('action ids are real menu commands', () => {
  const menu = source('../src/components/menu-model.js');
  for (const { id } of EMPTY_STATE_ACTIONS) {
    assert.ok(menu.includes(`'${id}'`), `${id} in menu-model`);
  }
});

test('view-pane renders the prompt and emits actions', () => {
  const pane = source('../src/components/view-pane.js');
  assert.match(pane, /data-empty-state/);
  assert.match(pane, /EMPTY_STATE_ACTIONS/);
  assert.match(pane, /empty-state-action/);
  // Only Perspective + empty shows it; view switches re-evaluate.
  assert.match(pane, /emptyScene && this\.viewType === 'perspective'/);
  assert.match(pane, /setEmptyScene/);
});

test('modeler-app syncs emptiness and dispatches menu commands', () => {
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /isSceneEmpty\(this\.store\.scene\)/);
  assert.match(app, /setEmptyScene\(empty\)/);
  assert.match(app, /'empty-state-action'/);
  assert.match(app, /runMenuCommand\(detail\.action\)/);
  // Scene changes (add/import/undo/delete-all) refresh it.
  assert.match(app, /kind === 'scene'[\s\S]{0,120}updateEmptyState\(\)/);
});
