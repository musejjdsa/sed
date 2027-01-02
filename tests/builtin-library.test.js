// Built-in library items: Standard Door (ADA) ships with SED,
// generated in code, always in Insert from Library, marked
// Built-in, not deletable, excluded from Export Pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createScene, worldMatrix } from '../src/model/scene-model.js';
import { transformPoint } from '../src/model/mat4.js';
import {
  placeLibraryItem, switchLibraryVariant,
} from '../src/model/library-item.js';
import {
  builtinLibraryItems, isBuiltinLibraryItem,
  userLibraryItems, withBuiltinLibraryItems,
} from '../src/model/builtin-library.js';
import {
  filterLocalLibrary, loadLocalLibrary,
} from '../src/app/library-storage.js';

const boundsOf = (scene) => {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const node of Object.values(scene.nodes)) {
    if (node.kind !== 'object') continue;
    const matrix = worldMatrix(scene, node.id);
    for (const vert of node.mesh.vertices) {
      transformPoint(matrix, vert).forEach((c, i) => {
        min[i] = Math.min(min[i], c);
        max[i] = Math.max(max[i], c);
      });
    }
  }
  return { min, size: max.map((c, i) => c - min[i]) };
};

test('standard door is built in with 8 variants', () => {
  const items = builtinLibraryItems();
  assert.equal(items.length, 1);
  const [door] = items;
  assert.equal(door.metadata.id, 'standard-door-ada');
  assert.equal(door.metadata.name, 'Standard Door (ADA)');
  assert.equal(door.metadata.category, 'Doors');
  assert.equal(door.defaultVariant, 'closed');
  assert.deepEqual(door.variants.map((v) => v.name), [
    'Closed', 'Slightly Open', 'Open Inward', 'Open Outward',
    'Closed Hinge Right', 'Slightly Open Hinge Right',
    'Open Inward Hinge Right', 'Open Outward Hinge Right',
  ]);
  assert.deepEqual(
    door.materials.map((m) => [m.name, m.color]),
    [['Door Off-White', '#f2efe9'], ['Satin Nickel', '#b8bcc0']],
  );
  // Searchable in the picker like any other item.
  assert.equal(filterLocalLibrary(items, 'ada door').length, 1);
  assert.equal(filterLocalLibrary(items, '', 'Doors').length, 1);
});

test('builtin items are fresh copies, generation is compact', () => {
  const [a] = builtinLibraryItems();
  a.metadata.name = 'Mutated';
  a.variants[0].nodes.length = 0;
  const [b] = builtinLibraryItems();
  assert.equal(b.metadata.name, 'Standard Door (ADA)');
  assert.ok(b.variants[0].nodes.length > 0);
  const source = fs.readFileSync(
    new URL('../src/model/builtin-library.js', import.meta.url),
    'utf8',
  );
  // Code generation, not an embedded ~780 KB JSON blob.
  assert.ok(source.length < 20000, `${source.length} bytes`);
});

test('every door variant places at ADA size on the ground', () => {
  const [door] = builtinLibraryItems();
  for (const variant of door.variants) {
    const scene = createScene();
    const instance = placeLibraryItem(scene, door, {
      variantId: variant.id,
    });
    assert.equal(scene.nodes[instance].name, 'Standard Door (ADA)');
    const { min, size } = boundsOf(scene);
    assert.ok(Math.abs(min[1]) < 1e-6, `${variant.name} base y`);
    assert.ok(Math.abs(size[1] - 2.032) < 1e-6,
      `${variant.name} height ${size[1]}`);
    // 36in slab plus hinge barrel / lever depth (slightly-open
    // foreshortens the long axis a little).
    const footprint = Math.max(size[0], size[2]);
    assert.ok(footprint > 0.89 && footprint < 0.94,
      `${variant.name} footprint ${footprint}`);
  }
  // Variant switching on a placed built-in works.
  const scene = createScene();
  const instance = placeLibraryItem(scene, door);
  assert.equal(
    switchLibraryVariant(scene, instance, 'open-inward'), true);
  assert.equal(
    scene.nodes[instance].library.variantId, 'open-inward');
});

test('picker merge: built-ins first, local duplicate shadowed', () => {
  const [door] = builtinLibraryItems();
  const own = {
    ...door,
    metadata: { ...door.metadata, id: 'my-door', name: 'My Door' },
  };
  const merged = withBuiltinLibraryItems([door, own]);
  assert.deepEqual(merged.map((i) => i.metadata.id),
    ['standard-door-ada', 'my-door']);
  // Empty local library still offers the door out of the box.
  assert.deepEqual(
    withBuiltinLibraryItems(loadLocalLibrary(null))
      .map((i) => i.metadata.id),
    ['standard-door-ada'],
  );
  assert.equal(isBuiltinLibraryItem(door), true);
  assert.equal(isBuiltinLibraryItem('standard-door-ada'), true);
  assert.equal(isBuiltinLibraryItem(own), false);
  assert.equal(isBuiltinLibraryItem(null), false);
  // Export Pack scope: user items only.
  assert.deepEqual(
    userLibraryItems(merged).map((i) => i.metadata.id),
    ['my-door'],
  );
});

test('app/dialog wiring: marked, undeletable, pack excludes', () => {
  const app = fs.readFileSync(
    new URL('../src/components/modeler-app.js', import.meta.url),
    'utf8',
  );
  const dialog = fs.readFileSync(
    new URL('../src/components/library-dialog.js', import.meta.url),
    'utf8',
  );
  assert.match(app, /withBuiltinLibraryItems\(\s*loadLocalLibrary/);
  assert.match(app, /isBuiltinLibraryItem\(detail\.itemId\)/);
  assert.match(app, /Built-in library items cannot be removed/);
  assert.match(app, /userLibraryItems\(this\.libraryItems\)/);
  assert.match(dialog, /builtin \? 'Built-in'/);
  assert.match(dialog, /builtin \? '' : `<sed-button data-library-delete/);
  assert.match(dialog, /userLibraryItems\(this\._items\)\.length/);
});
