// Unit tests for reference image planes (src/model/reference.js +
// scene-model integration). Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createScene, addBox, addReference, groupNodes, duplicateNode,
  serializeScene, deserializeScene, worldMatrix,
} from '../src/model/scene-model.js';
import {
  REFERENCE_VIEW_ROTATIONS, aspectFromDataUrl, fitReference,
  imageSizeFromDataUrl, isReferencePickable, normalizeReference,
  referenceHeight, referenceRotationForView,
} from '../src/model/reference.js';
import { compose, transformDirection } from '../src/model/mat4.js';

const closeVec = (a, b, eps = 1e-9) => a.every((c, i) => Math.abs(c - b[i]) < eps);

// Minimal PNG data URL with a real IHDR (800x400) — header only,
// enough for the size parser (it never decodes pixels).
const pngDataUrl = (width, height) => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // signature
  bytes.set([0, 0, 0, 13], 8); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`;
};

test('addReference: defaults (behind/front-side/visible/unlocked), naming, origin', () => {
  const scene = createScene();
  const id = addReference(scene, { image: pngDataUrl(800, 400) });
  const node = scene.nodes[id];
  assert.equal(node.kind, 'reference');
  assert.equal(node.name, 'Reference 1');
  assert.deepEqual(node.position, [0, 0, 0]);
  assert.deepEqual(node.rotationDeg, [0, 0, 0]); // faces front
  assert.equal(node.depth, 'behind');
  assert.equal(node.side, 'front');
  assert.equal(node.opacity, 1);
  assert.equal(node.showInPerspective, true);
  assert.equal(node.locked, false);
  assert.equal(node.visible, true);
  assert.equal(node.flipH, false);
  assert.equal(node.flipV, false);
  assert.ok(scene.roots.includes(id));
  const id2 = addReference(scene, { image: pngDataUrl(100, 100), view: 'right' });
  assert.equal(scene.nodes[id2].name, 'Reference 2');
});

test('aspect from image header; height derived from width / aspect', () => {
  const scene = createScene();
  const id = addReference(scene, { image: pngDataUrl(800, 400), width: 6 });
  assert.equal(scene.nodes[id].aspect, 2);
  assert.equal(referenceHeight(scene.nodes[id]), 3);
  // Explicit aspect wins over the header.
  const id2 = addReference(scene, { image: pngDataUrl(800, 400), aspect: 0.5, width: 2 });
  assert.equal(referenceHeight(scene.nodes[id2]), 4);
});

test('imageSizeFromDataUrl: PNG + JPEG headers, junk rejected', () => {
  assert.deepEqual(imageSizeFromDataUrl(pngDataUrl(1024, 768)), { width: 1024, height: 768 });
  // Minimal JPEG: SOI, APP0 segment, SOF0 with height 480 width 640.
  const jpeg = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0, length 4
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, // SOF0: 480 x 640
  ]);
  const url = `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}`;
  assert.deepEqual(imageSizeFromDataUrl(url), { width: 640, height: 480 });
  assert.equal(aspectFromDataUrl(url), 640 / 480);
  assert.equal(imageSizeFromDataUrl('data:image/png;base64,AAAA'), null);
  assert.equal(imageSizeFromDataUrl('not a data url'), null);
  assert.equal(aspectFromDataUrl(''), 1);
});

test('orientation: front normal toward each view camera, image-up = screen-up', () => {
  // Camera side + screen right/up per view (src/view/cameras.js).
  const expected = {
    front: { normal: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0] },
    right: { normal: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0] },
    rear: { normal: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0] },
    left: { normal: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0] },
    // Top: image-up points toward the rear (-Z), matching screen-up.
    top: { normal: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1] },
  };
  for (const [view, axes] of Object.entries(expected)) {
    const m = compose([0, 0, 0], referenceRotationForView(view));
    assert.ok(closeVec(transformDirection(m, [0, 0, 1]), axes.normal), `${view} normal`);
    assert.ok(closeVec(transformDirection(m, [1, 0, 0]), axes.right), `${view} right`);
    assert.ok(closeVec(transformDirection(m, [0, 1, 0]), axes.up), `${view} up`);
    // Right-handed frame (right x up = normal): image not mirrored.
    const r = transformDirection(m, [1, 0, 0]);
    const u = transformDirection(m, [0, 1, 0]);
    const cross = [
      r[1] * u[2] - r[2] * u[1],
      r[2] * u[0] - r[0] * u[2],
      r[0] * u[1] - r[1] * u[0],
    ];
    assert.ok(closeVec(cross, axes.normal), `${view} handedness`);
  }
  assert.deepEqual(Object.keys(REFERENCE_VIEW_ROTATIONS).sort(),
    ['front', 'left', 'rear', 'right', 'top']);
  // Unknown/perspective views face front.
  assert.deepEqual(referenceRotationForView('perspective'), [0, 0, 0]);
});

test('serialization round-trip preserves every reference field', () => {
  const scene = createScene();
  addBox(scene, {});
  const id = addReference(scene, {
    image: pngDataUrl(640, 480), view: 'left', width: 3.5, opacity: 0.4,
    depth: 'front', side: 'both', showInPerspective: false,
    locked: true, visible: false, flipH: true, position: [1, 2, 3],
  });
  const json = serializeScene(scene);
  assert.ok(!json.includes('"references"')); // no legacy per-view key
  const restored = deserializeScene(json);
  assert.deepEqual(restored.nodes[id], scene.nodes[id]);
  assert.equal(serializeScene(restored), json);
});

test('normalizeReference sanitizes junk values', () => {
  const node = normalizeReference({
    kind: 'reference', width: -2, aspect: 0, opacity: 7,
    depth: 'sideways', side: 'back', image: 42,
  });
  assert.equal(node.width, 4);
  assert.equal(node.aspect, 1);
  assert.equal(node.opacity, 1);
  assert.equal(node.depth, 'behind');
  assert.equal(node.side, 'front');
  assert.equal(node.image, '');
  assert.deepEqual(node.position, [0, 0, 0]);
});

test('legacy per-view references migrate to planes', () => {
  const scene = createScene();
  const boxId = addBox(scene, {});
  const legacy = JSON.stringify({
    version: 1,
    nodes: scene.nodes,
    roots: scene.roots,
    nextId: scene.nextId,
    references: {
      front: {
        dataUrl: pngDataUrl(800, 400), opacity: 0.5, scale: 1.5, offsetX: 40, offsetY: -9,
      },
      right: null,
      top: { dataUrl: pngDataUrl(400, 400), opacity: 0.8, scale: 1, offsetX: 0, offsetY: 0 },
      perspective: { dataUrl: pngDataUrl(100, 50), opacity: 0.3, scale: 2 },
    },
  });
  const restored = deserializeScene(legacy);
  const refs = Object.values(restored.nodes).filter((n) => n.kind === 'reference');
  assert.equal(refs.length, 3);
  const front = refs.find((n) => n.opacity === 0.5);
  assert.deepEqual(front.rotationDeg, [0, 0, 0]);
  assert.deepEqual(front.position, [0, 0, 0]);
  assert.equal(front.width, 6); // 4m * old scale 1.5
  assert.equal(front.aspect, 2); // recovered from the PNG header
  assert.equal(referenceHeight(front), 3);
  const top = refs.find((n) => n.opacity === 0.8);
  assert.deepEqual(top.rotationDeg, [-90, 0, 0]);
  // Legacy perspective image becomes a front-facing plane, not lost.
  const persp = refs.find((n) => n.opacity === 0.3);
  assert.deepEqual(persp.rotationDeg, [0, 0, 0]);
  assert.equal(persp.width, 8);
  assert.ok(restored.nodes[boxId]);
  // Re-export has no legacy key and round-trips.
  const json = serializeScene(restored);
  assert.ok(!json.includes('"references"'));
  assert.equal(serializeScene(deserializeScene(json)), json);
});

test('pickable: object mode only, never locked/hidden, perspective opt-out', () => {
  const scene = createScene();
  const id = addReference(scene, { image: pngDataUrl(10, 10) });
  const node = scene.nodes[id];
  assert.equal(isReferencePickable(node, { mode: 'object' }), true);
  for (const mode of ['vertex', 'edge', 'face']) {
    assert.equal(isReferencePickable(node, { mode }), false, mode);
  }
  assert.equal(isReferencePickable({ ...node, locked: true }, {}), false);
  assert.equal(isReferencePickable({ ...node, visible: false }, {}), false);
  assert.equal(isReferencePickable(node, { perspective: true }), true);
  assert.equal(
    isReferencePickable({ ...node, showInPerspective: false }, { perspective: true }),
    false,
  );
  assert.equal(
    isReferencePickable({ ...node, showInPerspective: false }, { perspective: false }),
    true,
  );
});

test('duplicate + group work; masks never target a reference', () => {
  const scene = createScene();
  const boxId = addBox(scene, {});
  const refId = addReference(scene, { image: pngDataUrl(800, 400), width: 5 });
  const copyId = duplicateNode(scene, refId);
  const copy = scene.nodes[copyId];
  assert.equal(copy.kind, 'reference');
  assert.equal(copy.name, 'Reference 1 copy');
  assert.equal(copy.width, 5);
  assert.equal(copy.image, scene.nodes[refId].image);
  copy.position[0] += 10; // copy transform is independent
  assert.notEqual(scene.nodes[refId].position[0], copy.position[0]);

  const groupId = groupNodes(scene, [boxId, refId]);
  assert.equal(scene.nodes[groupId].kind, 'group');
  const m = worldMatrix(scene, refId); // grouped plane still transforms
  assert.ok(m.every(Number.isFinite));

  // A maskFor pointing at a reference is cleared on import.
  scene.nodes[boxId].maskFor = refId;
  const restored = deserializeScene(serializeScene(scene));
  assert.equal(restored.nodes[boxId].maskFor, null);
});

test('fitReference: 90% of view height, centered on the view center', () => {
  // Front: x/y from the view center, z projected to the origin plane.
  const front = fitReference({
    view: 'front', viewHeight: 10, center: [2, 3, 7], aspect: 2,
  });
  assert.equal(front.height, 9); // 90% of 10, margin top and bottom
  assert.equal(front.width, 18);
  assert.deepEqual(front.position, [2, 3, 0]);
  // Rear shares the front plane.
  assert.deepEqual(
    fitReference({ view: 'rear', viewHeight: 10, center: [-2, 3, -7], aspect: 1 }).position,
    [-2, 3, 0],
  );
  // Right/left: z/y kept (world coords, no sign flip), x zeroed.
  assert.deepEqual(
    fitReference({ view: 'right', viewHeight: 10, center: [5, 3, -4], aspect: 1 }).position,
    [0, 3, -4],
  );
  assert.deepEqual(
    fitReference({ view: 'left', viewHeight: 10, center: [-5, 3, 4], aspect: 1 }).position,
    [0, 3, 4],
  );
  // Top: x/z kept, y zeroed.
  assert.deepEqual(
    fitReference({ view: 'top', viewHeight: 10, center: [2, 9, -3], aspect: 1 }).position,
    [2, 0, -3],
  );
  // Perspective/unknown face front; missing center falls back to origin.
  assert.deepEqual(
    fitReference({ view: 'perspective', viewHeight: 10, center: [1, 2, 3], aspect: 1 }).position,
    [1, 2, 0],
  );
  assert.deepEqual(fitReference({ view: 'front', viewHeight: 10, aspect: 1 }).position, [0, 0, 0]);
});

test('fitReference: width clamp 0.5-50, height follows aspect; junk sanitized', () => {
  const wide = fitReference({ view: 'front', viewHeight: 100, center: [0, 0, 0], aspect: 2 });
  assert.equal(wide.width, 50);
  assert.equal(wide.height, 25); // clamped width, aspect preserved
  const tiny = fitReference({ view: 'front', viewHeight: 0.1, center: [0, 0, 0], aspect: 0.5 });
  assert.equal(tiny.width, 0.5);
  assert.equal(tiny.height, 1);
  const junk = fitReference({ view: 'front', viewHeight: NaN, center: [NaN, 2], aspect: -1 });
  assert.equal(junk.width, 0.9 * 9); // 9m fallback height, aspect 1
  assert.deepEqual(junk.position, [0, 2, 0]);
});
