// Corrupt-hierarchy resilience (v1.30.1): Sampson's autosave had
// groups listing deleted children (n22→n18/n19, n23→n24/n27) and
// orphan nodes unreachable from roots (n12/n21/n23/n26). Restore
// must repair + report, never fail; operations must not create
// dangling references in the first place.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createScene, addBox, groupNodes, ungroupNode, duplicateNode,
  deleteNode, cleaveObjects, serializeScene, deserializeScene,
  deserializeSceneWithReport, validateSceneHierarchy,
  repairSceneHierarchy, hierarchyRepairSummary,
} from '../src/model/scene-model.js';
import {
  AUTOSAVE_KEY, Autosaver, loadAutosave,
} from '../src/app/autosave.js';
import { Store } from '../src/app/store.js';

const assertValid = (scene) => assert.deepEqual(
  validateSceneHierarchy(scene), [],
);

// Sanitized copy of the corrupted autosave: same ids, kinds, names,
// roots and dangling references; reference images stripped, meshes
// emptied, materials dropped.
const corruptedAutosave = () => {
  const object = (id, name) => ({
    id, kind: 'object', name, color: '#888888', materialId: null,
    mesh: { vertices: [], faces: [], faceMaterials: [] },
    position: [0, 0, 0], rotationDeg: [0, 0, 0], maskFor: null,
  });
  const reference = (id, name) => ({
    id, kind: 'reference', name, image: '', aspect: 1, width: 4,
    position: [0, 0, 0], rotationDeg: [0, 0, 0],
  });
  const group = (id, name, children) => ({
    id, kind: 'group', name, children,
    position: [0, 0, 0], rotationDeg: [0, 0, 0],
  });
  return JSON.stringify({
    savedAt: 1798060890524,
    scene: {
      version: 1,
      roots: ['n4', 'n11', 'n22', 'n17', 'n20', 'n25', 'n28', 'n29'],
      nextId: 30,
      materials: {},
      nextMaterialId: 1,
      nodes: {
        n4: reference('n4', 'Reference 1'),
        n11: reference('n11', 'Reference 2'),
        n12: object('n12', 'Box A cleave'),
        n17: object('n17', 'Box 6 cleave'),
        n20: object('n20', 'Box 6 cleave copy'),
        n21: object('n21', 'Box A cleave copy'),
        n22: group('n22', 'Group 3', ['n18', 'n19']),
        n23: group('n23', 'Group 3 copy', ['n24', 'n27']),
        n25: object('n25', 'Box 6 cleave copy'),
        n26: object('n26', 'Box A cleave copy'),
        n28: object('n28', 'Box 6 cleave copy copy'),
        n29: object('n29', 'Box A cleave copy copy'),
      },
    },
  });
};

test('exact corrupted autosave repairs: missing dropped, orphans recovered, empty groups pruned', () => {
  const storage = {
    map: new Map([[AUTOSAVE_KEY, corruptedAutosave()]]),
    getItem(key) { return this.map.get(key) ?? null; },
    setItem(key, value) { this.map.set(key, value); },
  };
  const loaded = loadAutosave(storage);
  assert.equal(loaded.status, 'ok');
  assertValid(loaded.scene);
  // Repair-emptied groups are gone; every real node survives.
  assert.equal(loaded.scene.nodes.n22, undefined);
  assert.equal(loaded.scene.nodes.n23, undefined);
  assert.deepEqual(
    [...loaded.scene.roots].sort(),
    ['n11', 'n12', 'n17', 'n20', 'n21', 'n25', 'n26', 'n28', 'n29', 'n4'],
  );
  assert.deepEqual(loaded.repairReport.missingChildren, [
    { parent: 'n22', child: 'n18' },
    { parent: 'n22', child: 'n19' },
    { parent: 'n23', child: 'n24' },
    { parent: 'n23', child: 'n27' },
  ]);
  assert.deepEqual(
    [...loaded.repairReport.orphansRecovered].sort(),
    ['n12', 'n21', 'n26'],
  );
  assert.deepEqual(
    [...loaded.repairReport.emptyGroupsRemoved].sort(),
    ['n22', 'n23'],
  );
  assert.match(loaded.repairSummary, /missing child/);
  assert.match(loaded.repairSummary, /orphan/);

  // The repaired scene overwrites the corrupt autosave, so the
  // next refresh starts clean with nothing left to repair.
  const saver = new Autosaver({
    storage,
    getSceneJson: () => serializeScene(loaded.scene),
  });
  saver.schedule();
  assert.equal(saver.flush(), true);
  const reloaded = loadAutosave(storage);
  assert.equal(reloaded.status, 'ok');
  assert.equal(reloaded.repairSummary, null);
  assertValid(reloaded.scene);
});

test('validator catches dangling, duplicate, cycle, orphan, nextId reuse', () => {
  const scene = createScene();
  const a = addBox(scene);
  const b = addBox(scene);
  const g = groupNodes(scene, [a, b]);
  assertValid(scene);
  scene.nodes[g].children.push('missing', a);
  scene.roots.push(g, 'gone');
  scene.nextId = 1;
  const issues = validateSceneHierarchy(scene).join('\n');
  assert.match(issues, /missing child/);
  assert.match(issues, /missing root gone/);
  assert.match(issues, /claimed by/);
  assert.match(issues, /nextId/);
  const summary = hierarchyRepairSummary(repairSceneHierarchy(scene));
  assert.match(summary, /missing/);
  assertValid(scene);
  assert.deepEqual(scene.nodes[g].children, [a, b]);
});

test('serialize never persists a corrupt hierarchy', () => {
  const scene = createScene();
  const a = addBox(scene);
  const b = addBox(scene);
  const g = groupNodes(scene, [a, b]);
  delete scene.nodes[a]; // simulate corruption behind the model's back
  scene.roots = scene.roots.filter((id) => id !== g); // orphan group
  const data = JSON.parse(serializeScene(scene));
  assertValid(deserializeScene(JSON.stringify(data)));
  assertValid(scene); // repaired in place
  assert.deepEqual(scene.nodes[g].children, [b]);
  assert.ok(scene.roots.includes(g));
});

test('duplicate nested group, then delete originals: copy stays intact', () => {
  const scene = createScene();
  const a = addBox(scene, { position: [-2, 1, 0] });
  const b = addBox(scene, { position: [2, 1, 0] });
  const c = addBox(scene, { position: [0, 4, 0] });
  const inner = groupNodes(scene, [a, b]);
  const outer = groupNodes(scene, [inner, c]);
  const copy = duplicateNode(scene, outer);
  assertValid(scene);
  deleteNode(scene, outer); // original subtree gone
  assertValid(scene);
  const copyChildren = scene.nodes[copy].children;
  assert.equal(copyChildren.length, 2);
  const innerCopy = copyChildren.find(
    (id) => scene.nodes[id].kind === 'group',
  );
  assert.equal(scene.nodes[innerCopy].children.length, 2);
  // Deleting a copied child leaves no dangling reference.
  deleteNode(scene, scene.nodes[innerCopy].children[0]);
  assertValid(scene);
  assert.equal(scene.nodes[innerCopy].children.length, 1);
});

test('duplicate/delete tolerate pre-existing dangling references', () => {
  const scene = createScene();
  const a = addBox(scene);
  const b = addBox(scene);
  const g = groupNodes(scene, [a, b]);
  scene.nodes[g].children.push('missing');
  const copy = duplicateNode(scene, g); // must not crash on 'missing'
  assertValid(scene);
  assert.equal(scene.nodes[copy].children.length, 2);
  // A node claimed by two groups: deleting it removes both claims.
  const other = groupNodes(scene, [addBox(scene), addBox(scene)]);
  scene.nodes[other].children.push(a);
  deleteNode(scene, a);
  assert.ok(!scene.nodes[g].children.includes(a));
  assert.ok(!scene.nodes[other].children.includes(a));
  assertValid(scene);
  assert.equal(duplicateNode(scene, 'missing'), null);
});

test('group/ungroup/cleave/undo keep the invariant', () => {
  const store = new Store();
  const [a, b] = store.scene.roots;
  store.selectNodes([a, b]);
  store.groupSelected();
  const group = store.selection.nodes[0];
  assertValid(store.scene);
  store.duplicateSelected();
  assertValid(store.scene);
  store.selectNodes([group]);
  store.ungroupSelected();
  assertValid(store.scene);
  store.undo();
  assertValid(store.scene);
  store.redo();
  assertValid(store.scene);
  // Cleave a grouped object: both halves stay in the group.
  const scene = createScene();
  const x = addBox(scene, { position: [0, 1, 0] });
  const y = addBox(scene, { position: [4, 1, 0] });
  const g = groupNodes(scene, [x, y]);
  const result = cleaveObjects(scene, [x], {
    normal: [1, 0, 0], w: 0,
  });
  assert.ok(result.cleaved.length);
  assertValid(scene);
  assert.equal(scene.nodes[g].children.length, 3);
});

test('import of corrupt scene repairs and reports in status/diagnostics', () => {
  const store = new Store();
  const { scene } = deserializeSceneWithReport(
    JSON.parse(corruptedAutosave()).scene,
  );
  assertValid(scene);
  store.importScene(JSON.stringify(JSON.parse(corruptedAutosave()).scene));
  assertValid(store.scene);
  assert.match(store.status, /hierarchy repaired/);
  assert.ok(store.diagnostics.some(
    (entry) => entry.action === 'Import scene'
      && /repaired/.test(entry.details),
  ));
});
