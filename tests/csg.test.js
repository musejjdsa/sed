// Unit tests for mask CSG (src/model/csg.js), sphere/cylinder
// primitives, and mask assignments in the scene model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBoxMesh, createSphereMesh, createCylinderMesh,
  isWatertight, signedVolume,
} from '../src/model/mesh-data.js';
import { subtractMeshes } from '../src/model/csg.js';
import {
  createScene, addBox, addSphere, groupNodes, ungroupNode, deleteNode,
  duplicateNode, masksApplyingTo, isMask, serializeScene, deserializeScene,
} from '../src/model/scene-model.js';

const shift = (mesh, dx, dy, dz) => ({
  vertices: mesh.vertices.map(([x, y, z]) => [x + dx, y + dy, z + dz]),
  faces: mesh.faces,
});
const close = (a, b, tol) => Math.abs(a - b) <= tol;

test('sphere primitive: watertight, outward, volume near 4/3πr³', () => {
  const sphere = createSphereMesh(1);
  assert.ok(isWatertight(sphere));
  assert.ok(close(signedVolume(sphere), (4 / 3) * Math.PI, 0.2),
    `volume ${signedVolume(sphere)}`);
  const big = createSphereMesh(2, 20, 14);
  assert.ok(isWatertight(big));
  assert.ok(close(signedVolume(big), (4 / 3) * Math.PI * 8, 1.6));
});

test('cylinder primitive: watertight, outward, volume near πr²h', () => {
  const cylinder = createCylinderMesh(1, 2);
  assert.ok(isWatertight(cylinder));
  assert.ok(close(signedVolume(cylinder), Math.PI * 2, 0.15),
    `volume ${signedVolume(cylinder)}`);
});

test('cube minus sphere inside: corners remain, cavity surface present', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = subtractMeshes(cube, [createSphereMesh(0.9)]);
  const expected = 8 - signedVolume(createSphereMesh(0.9));
  assert.ok(close(result.volume, expected, 0.05),
    `volume ${result.volume}, expected ~${expected}`);
  assert.ok(result.triangles.some((t) => t.faceIndex === -1),
    'cavity triangles from the mask');
  assert.ok(result.triangles.some((t) => t.faceIndex >= 0),
    'target surface triangles remain');
  assert.equal(result.edges.length, 12, 'cube edges survive unclipped');
});

test('mask protruding through a face cuts correctly', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = subtractMeshes(cube, [shift(createSphereMesh(1), 1, 0, 0)]);
  // Half the sphere (faceted) is inside the cube.
  const expected = 8 - signedVolume(createSphereMesh(1)) / 2;
  assert.ok(close(result.volume, expected, 0.15),
    `volume ${result.volume}, expected ~${expected}`);
});

test('box mask overlapping half the cube: exact remaining volume', () => {
  const cube = createBoxMesh(2, 2, 2);
  const result = subtractMeshes(cube, [shift(createBoxMesh(2, 2, 2), 1, 0, 0)]);
  assert.ok(close(result.volume, 4, 1e-6), `volume ${result.volume}`);
});

test('disjoint mask changes nothing; containing mask removes everything', () => {
  const cube = createBoxMesh(2, 2, 2);
  const disjoint = subtractMeshes(cube, [shift(createSphereMesh(0.5), 5, 0, 0)]);
  assert.ok(close(disjoint.volume, 8, 1e-9));
  assert.equal(disjoint.edges.length, 12);
  const contained = subtractMeshes(cube, [createSphereMesh(3)]);
  assert.equal(contained.triangles.length, 0);
  assert.ok(close(contained.volume, 0, 1e-9));
});

test('multiple masks subtract sequentially', () => {
  const cube = createBoxMesh(2, 2, 2);
  const left = shift(createBoxMesh(1, 2, 2), -0.5, 0, 0);
  const right = shift(createBoxMesh(1, 2, 2), 0.5, 0, 0);
  const result = subtractMeshes(cube, [left, right]);
  assert.ok(close(result.volume, 0, 1e-6), `volume ${result.volume}`);
  const oneSide = subtractMeshes(cube, [left]);
  assert.ok(close(oneSide.volume, 4, 1e-6));
});

test('inverted-winding wedge mask subtracts, not intersects', () => {
  // Sampson's exported scene: wedge faces wind inward (negative signed
  // volume), which used to flip BSP inside/outside so only the
  // cube∩wedge overlap persisted.
  const cube = shift(createBoxMesh(2, 2, 2), 0, 1.25, 0);
  const wedge = {
    vertices: [
      [-1, 0, -1], [1, 0, -1], [1, 0, 1],
      [-1, 0, 1], [-1, 2, -1], [-1, 2, 1],
    ].map(([x, y, z]) => [x - 0.25, y, z]),
    faces: [[3, 2, 1, 0], [0, 3, 5, 4], [2, 3, 5], [1, 2, 5, 4], [0, 1, 4]],
  };
  assert.ok(signedVolume(wedge) < 0, 'fixture really is inverted');
  const corrected = {
    vertices: wedge.vertices,
    faces: wedge.faces.map((face) => [...face].reverse()),
  };
  const result = subtractMeshes(cube, [wedge]);
  const reference = subtractMeshes(cube, [corrected]);
  // Cube 8 − intersection 2.25 = 5.75 (intersection-only was the bug).
  assert.ok(close(result.volume, 5.75, 1e-6), `volume ${result.volume}`);
  assert.ok(close(result.volume, reference.volume, 1e-9),
    `inverted ${result.volume} vs corrected ${reference.volume}`);
  assert.ok(result.volume < 8 && result.volume > 2.25);
});

test('native import preserves winding (Flip Faces is user data)', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const inverted = addBox(scene, { name: 'Inverted', position: [4, 1, 0] });
  scene.nodes[inverted].mesh.faces = scene.nodes[inverted].mesh.faces
    .map((face) => [...face].reverse());
  assert.ok(signedVolume(scene.nodes[inverted].mesh) < 0);
  const cubeFacesBefore = JSON.stringify(scene.nodes[cube].mesh.faces);

  const restored = deserializeScene(serializeScene(scene));
  assert.ok(signedVolume(restored.nodes[inverted].mesh) < 0,
    'inverted mesh stays inverted on native import');
  assert.ok(isWatertight(restored.nodes[inverted].mesh));
  assert.equal(JSON.stringify(restored.nodes[cube].mesh.faces), cubeFacesBefore,
    'correctly wound mesh untouched');
});

test('native import preserves inconsistent winding too', () => {
  // One inconsistently wound face fails isWatertight and the signed
  // volume is clearly negative — native import still preserves it.
  const scene = createScene();
  const wedge = addBox(scene, { name: 'Wedge-ish' });
  const mesh = scene.nodes[wedge].mesh;
  mesh.faces = mesh.faces.map((face) => [...face].reverse());
  mesh.faces[0] = [...mesh.faces[0]].reverse(); // one face back: inconsistent
  assert.ok(!isWatertight(mesh), 'fixture is not watertight');
  assert.ok(signedVolume(mesh) < -1e-9, 'but clearly inside-out');

  const restored = deserializeScene(serializeScene(scene));
  assert.ok(signedVolume(restored.nodes[wedge].mesh) < -1e-9,
    'winding preserved; Recalculate Outside is the explicit repair');
});

test('Space-export scene imports: cube + wedge mask, difference 5.75', () => {
  // Sampson's exact exported scene (Space flat format): a cube and an
  // inside-out, not-quite-watertight wedge masking it. Previously
  // this format would not import at all, and the wedge winding made
  // the mask intersect instead of subtract.
  const spaceScene = {
    app: 'SED',
    objects: [
      {
        id: 'o4', kind: 'box', name: 'Box 4',
        vertices: [
          { x: -1, y: -1, z: -1 }, { x: 1, y: -1, z: -1 },
          { x: 1, y: 1, z: -1 }, { x: -1, y: 1, z: -1 },
          { x: -1, y: -1, z: 1 }, { x: 1, y: -1, z: 1 },
          { x: 1, y: 1, z: 1 }, { x: -1, y: 1, z: 1 },
        ],
        faces: [[4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6],
          [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4]],
        position: { x: 0, y: 1.25, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
        scale: 1, color: '#9a6bc7', groupId: null, maskTarget: null,
      },
      {
        id: 'o5', kind: 'wedge', name: 'Wedge 5',
        vertices: [
          { x: -1, y: 0, z: -1 }, { x: 1, y: 0, z: -1 },
          { x: 1, y: 0, z: 1 }, { x: -1, y: 0, z: 1 },
          { x: -1, y: 2, z: -1 }, { x: -1, y: 2, z: 1 },
        ],
        faces: [[3, 2, 1, 0], [0, 3, 5, 4], [2, 3, 5], [1, 2, 5, 4], [0, 1, 4]],
        position: { x: -0.25, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
        scale: 1, color: '#c7b458', groupId: null,
        maskTarget: { type: 'object', id: 'o4' },
      },
    ],
    groups: [],
  };
  const scene = deserializeScene(JSON.stringify(spaceScene));
  assert.deepEqual([...scene.roots].sort(), ['o4', 'o5'], 'ids preserved');
  const cube = scene.nodes.o4;
  const wedge = scene.nodes.o5;
  assert.equal(cube.name, 'Box 4');
  assert.equal(cube.color, '#9a6bc7');
  assert.deepEqual(cube.position, [0, 1.25, 0]);
  assert.deepEqual(wedge.position, [-0.25, 0, 0]);
  assert.equal(wedge.maskFor, 'o4', 'maskTarget converted to maskFor');
  assert.deepEqual(masksApplyingTo(scene, 'o4'), ['o5']);
  assert.ok(!isWatertight(wedge.mesh), 'wedge still not watertight');
  assert.ok(signedVolume(wedge.mesh) > 0, 'wedge winding repaired on import');

  const result = subtractMeshes(
    shift(cube.mesh, ...cube.position),
    [shift(wedge.mesh, ...wedge.position)],
  );
  assert.ok(close(result.volume, 5.75, 1e-6), `volume ${result.volume}`);
});

test('Space-export groups, scale baking, reference, unknown kinds', () => {
  const boxObject = (id, extra = {}) => ({
    id, kind: 'box', name: id,
    vertices: createBoxMesh(2, 2, 2).vertices.map(([x, y, z]) => ({ x, y, z })),
    faces: createBoxMesh(2, 2, 2).faces,
    position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 45, z: 0 },
    scale: 1, color: '#123456', groupId: null, maskTarget: null,
    ...extra,
  });
  const scene = deserializeScene(JSON.stringify({
    app: 'SED',
    objects: [
      boxObject('a', { groupId: 'g1', scale: 2 }),
      boxObject('b', { groupId: 'g1' }),
      boxObject('cutter', { maskTarget: { type: 'group', id: 'g1' } }),
      {
        id: 'ref1', kind: 'reference', name: 'Blueprint',
        image: 'data:image/png;base64,iVBORw0KGgo=', width: 3, aspect: 1.5,
        opacity: 0.6, depth: 'front', position: { x: 0, y: 1, z: -2 },
        rotation: { x: 0, y: 0, z: 0 },
      },
      { id: 'mystery', kind: 'torus-knot', name: 'No mesh data' },
    ],
    groups: [{ id: 'g1', name: 'Pair', memberIds: ['a', 'b'] }],
  }));

  assert.equal(scene.nodes.mystery, undefined, 'unknown kind skipped, no crash');
  assert.equal(scene.nodes.g1.kind, 'group');
  assert.deepEqual(scene.nodes.g1.children, ['a', 'b']);
  assert.deepEqual([...scene.roots].sort(), ['cutter', 'g1', 'ref1']);
  // Uniform scale baked into vertices: 2m box at scale 2 = 64 m³.
  assert.ok(close(signedVolume(scene.nodes.a.mesh), 64, 1e-9),
    `scaled volume ${signedVolume(scene.nodes.a.mesh)}`);
  assert.deepEqual(scene.nodes.a.rotationDeg, [0, 45, 0], 'rotation degrees kept');
  assert.equal(scene.nodes.cutter.maskFor, 'g1', 'group mask target converted');
  assert.deepEqual(masksApplyingTo(scene, 'a'), ['cutter']);
  assert.deepEqual(masksApplyingTo(scene, 'b'), ['cutter']);
  const ref = scene.nodes.ref1;
  assert.equal(ref.kind, 'reference');
  assert.equal(ref.width, 3);
  assert.equal(ref.aspect, 1.5);
  assert.equal(ref.opacity, 0.6);
  assert.equal(ref.depth, 'front');
  assert.deepEqual(ref.position, [0, 1, -2]);
});

test('mask assignments: apply, group target, delete/ungroup clearing', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const other = addBox(scene, { name: 'Other', position: [4, 1, 0] });
  const sphere = addSphere(scene, { name: 'Sphere' });
  scene.nodes[sphere].maskFor = cube;
  assert.deepEqual(masksApplyingTo(scene, cube), [sphere]);
  assert.deepEqual(masksApplyingTo(scene, other), []);
  assert.ok(isMask(scene, sphere));

  // Group target: mask applies to every object in the group.
  const group = groupNodes(scene, [cube, other]);
  scene.nodes[sphere].maskFor = group;
  assert.deepEqual(masksApplyingTo(scene, cube), [sphere]);
  assert.deepEqual(masksApplyingTo(scene, other), [sphere]);
  // Ungrouping dissolves the target: mask becomes a normal object.
  ungroupNode(scene, group);
  assert.equal(scene.nodes[sphere].maskFor, null);

  // Deleting the target clears the assignment.
  scene.nodes[sphere].maskFor = cube;
  deleteNode(scene, cube);
  assert.equal(scene.nodes[sphere].maskFor, null);
  assert.ok(!isMask(scene, sphere));
});

test('mask assignments survive serialization; dangling ones normalize', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const sphere = addSphere(scene, { name: 'Sphere' });
  scene.nodes[sphere].maskFor = cube;
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[sphere].maskFor, cube);

  const dangling = deserializeScene(JSON.stringify({
    version: 1,
    roots: [sphere],
    nextId: 9,
    nodes: {
      [sphere]: { ...scene.nodes[sphere], maskFor: 'missing' },
    },
  }));
  assert.equal(dangling.nodes[sphere].maskFor, null);
});

test('duplicating a mask keeps its target; duplicating both remaps', () => {
  const scene = createScene();
  const cube = addBox(scene, { name: 'Cube' });
  const sphere = addSphere(scene, { name: 'Sphere' });
  scene.nodes[sphere].maskFor = cube;
  const sphereCopy = duplicateNode(scene, sphere);
  assert.equal(scene.nodes[sphereCopy].maskFor, cube);

  const group = groupNodes(scene, [cube, sphere]);
  const groupCopy = duplicateNode(scene, group);
  const copiedChildren = scene.nodes[groupCopy].children;
  const copiedSphere = copiedChildren
    .find((id) => scene.nodes[id].name.startsWith('Sphere'));
  const copiedCube = copiedChildren
    .find((id) => scene.nodes[id].name.startsWith('Cube'));
  assert.equal(scene.nodes[copiedSphere].maskFor, copiedCube);
});
