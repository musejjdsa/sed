// Duplicate naming (v1.43.1): plain and linked duplicates take
// the first free " (n)" suffix instead of " copy" / " instance".
// A numbered source stays in its series; group descendants and
// materials follow the same rule in their own name sets.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createScene, addBox, addReference, duplicateNode,
  duplicateLinkedNode, groupNodes,
} from '../src/model/scene-model.js';
import {
  createMaterial, duplicateMaterial,
} from '../src/model/materials.js';
import { nextDuplicateName } from '../src/model/naming.js';

test('plain duplicates advance (1), (2), ... from the source series', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box' });
  const first = duplicateNode(scene, box);
  const second = duplicateNode(scene, box);
  const third = duplicateNode(scene, first);

  assert.equal(scene.nodes[first].name, 'Box (1)');
  assert.equal(scene.nodes[second].name, 'Box (2)');
  // Duplicating "Box (1)" continues the series, never "(1) (1)".
  assert.equal(scene.nodes[third].name, 'Box (3)');
});

test('first free suffix fills gaps among existing scene names', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box' });
  addBox(scene, { name: 'Box (1)' });
  addBox(scene, { name: 'Box (3)' });

  const copy = duplicateNode(scene, box);
  assert.equal(scene.nodes[copy].name, 'Box (2)');
  assert.equal(
    nextDuplicateName('Box (3)', ['Box', 'Box (1)', 'Box (2)', 'Box (3)']),
    'Box (4)',
  );
});

test('linked duplicates use numbered names too', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box' });
  const first = duplicateLinkedNode(scene, box);
  const second = duplicateLinkedNode(scene, first);

  assert.equal(scene.nodes[first].name, 'Box (1)');
  assert.equal(scene.nodes[second].name, 'Box (2)');
  assert.equal(scene.nodes[box].meshId, scene.nodes[second].meshId);
});

test('group duplicate numbers the group and every descendant', () => {
  const scene = createScene();
  const box = addBox(scene, { name: 'Box' });
  const otherBox = addBox(scene, { name: 'Box' });
  const reference = addReference(scene, {
    name: 'Blueprint', image: '', aspect: 1, width: 2,
  });
  addBox(scene, { name: 'Box (1)' });
  const group = groupNodes(scene, [box, otherBox, reference]);
  scene.nodes[group].name = 'Assembly';

  const copy = duplicateNode(scene, group);
  const copiedChildren = scene.nodes[copy].children;

  assert.equal(scene.nodes[copy].name, 'Assembly (1)');
  assert.deepEqual(
    copiedChildren.map((id) => scene.nodes[id].name),
    ['Box (2)', 'Box (3)', 'Blueprint (1)'],
  );

  const linkedCopy = duplicateLinkedNode(scene, group);
  assert.equal(scene.nodes[linkedCopy].name, 'Assembly (2)');
  // Linked group (v1.83.0): internal structure is shared, so
  // internal names are kept, not numbered.
  assert.deepEqual(
    scene.nodes[linkedCopy].children.map((id) => scene.nodes[id].name),
    ['Box', 'Box', 'Blueprint'],
  );
});

test('material duplicates use the same numbered series', () => {
  const scene = createScene();
  const red = createMaterial(scene, { name: 'Red' });
  const first = duplicateMaterial(scene, red);
  const second = duplicateMaterial(scene, first);

  assert.equal(scene.materials[first].name, 'Red (1)');
  assert.equal(scene.materials[second].name, 'Red (2)');
});
