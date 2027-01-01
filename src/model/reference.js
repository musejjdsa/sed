// Reference image planes: scene nodes of kind 'reference' — a flat,
// unlit textured plane living in the 3D scene (like Blender's image
// empties / Maya's fixed image planes), replacing the old per-view
// screen-space background image. Pure model code: no Three.js, no DOM.
//
// Local plane axes: +X is image-right, +Y is image-up, +Z is the image
// front normal (the side the image reads correctly from). A plane
// "facing" a view has its front normal pointing at that view's camera
// and image-up matching the view's screen-up, so the image is never
// mirrored in its intended view:
//   front  camera at +Z, screen right +X, up +Y  -> rotation [0, 0, 0]
//   right  camera at +X, screen right -Z, up +Y  -> rotation [0, 90, 0]
//   rear   camera at -Z, screen right -X, up +Y  -> rotation [0, 180, 0]
//   left   camera at -X, screen right +Z, up +Y  -> rotation [0, -90, 0]
//   top    camera at +Y, screen right +X, up -Z  -> rotation [-90, 0, 0]
// For Top, image-up therefore points toward the rear (-Z), matching
// the top view's screen-up (see VIEW_DEFS in src/view/cameras.js).

import {
  normalizeNodeVisibility, nodeVisibility,
} from './visibility.js';
import { compose, transformPoint } from './mat4.js';

export const REFERENCE_DEPTHS = ['behind', 'normal', 'front'];
export const REFERENCE_SIDES = ['front', 'both'];
export const REFERENCE_VIEWS = ['front', 'right', 'rear', 'left', 'top'];

export const REFERENCE_VIEW_ROTATIONS = {
  front: [0, 0, 0],
  right: [0, 90, 0],
  rear: [0, 180, 0],
  left: [0, -90, 0],
  top: [-90, 0, 0],
};

export const referenceRotationForView = (view) => [
  ...(REFERENCE_VIEW_ROTATIONS[view] ?? REFERENCE_VIEW_ROTATIONS.front),
];

export const REFERENCE_DEFAULTS = {
  width: 4,
  aspect: 1,
  opacity: 1,
  depth: 'behind',
  side: 'front',
  showInPerspective: true,
  locked: false,
  visibility: 'on',
  visible: true,
  flipH: false,
  flipV: false,
  // Pending crop in display fractions {left, top, right, bottom}
  // (as seen on the plane, flips included), or null = uncropped.
  crop: null,
  // Baked plane transform (Apply Transforms): the image quad's
  // offset/orientation inside the node, so applying the node's
  // position/rotation can reset those to zero while the plane
  // itself stays exactly where it was in the world. Identity
  // until an apply bakes something into it.
  bakedPosition: [0, 0, 0],
  bakedRotationDeg: [0, 0, 0],
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Fill defaults and sanitize a reference node's fields in place
// (imported/hand-edited JSON may be missing or out of range).
export const normalizeReference = (node) => {
  node.width = Number.isFinite(node.width) && node.width > 0
    ? clamp(node.width, 0.01, 500) : REFERENCE_DEFAULTS.width;
  node.aspect = Number.isFinite(node.aspect) && node.aspect > 0
    ? node.aspect : REFERENCE_DEFAULTS.aspect;
  node.opacity = Number.isFinite(node.opacity)
    ? clamp(node.opacity, 0, 1) : REFERENCE_DEFAULTS.opacity;
  if (!REFERENCE_DEPTHS.includes(node.depth)) node.depth = REFERENCE_DEFAULTS.depth;
  if (!REFERENCE_SIDES.includes(node.side)) node.side = REFERENCE_DEFAULTS.side;
  node.showInPerspective = node.showInPerspective !== false;
  node.locked = node.locked === true;
  // Tri-state visibility unifies with every other node kind;
  // legacy visible:false migrates to 'off' (visibility.js).
  normalizeNodeVisibility(node);
  node.flipH = node.flipH === true;
  node.flipV = node.flipV === true;
  node.crop = normalizeCrop(node.crop);
  if (typeof node.image !== 'string') node.image = '';
  if (!Array.isArray(node.position)) node.position = [0, 0, 0];
  if (!Array.isArray(node.rotationDeg)) node.rotationDeg = [0, 0, 0];
  const vec3 = (value) => [0, 1, 2].map(
    (axis) => (Number.isFinite(value?.[axis]) ? value[axis] : 0),
  );
  node.bakedPosition = vec3(node.bakedPosition);
  node.bakedRotationDeg = vec3(node.bakedRotationDeg);
  return node;
};

// Height is always derived from width + aspect, never stored.
export const referenceHeight = (node) => node.width / node.aspect;

// --- crop -------------------------------------------------------------------
// A pending crop is {left, top, right, bottom} in display fractions
// of the full image (0..1, top measured from the top, flips already
// accounted for — it is the rectangle the user sees/drags). The
// plane shrinks to that sub-rectangle at the same scale/position it
// occupied, so Apply Crop (bake pixels, clear crop) is appearance-
// identical. Full-frame/invalid crops normalize to null (uncropped).
export const MIN_CROP_FRACTION = 0.01;

export const normalizeCrop = (crop) => {
  if (!crop || typeof crop !== 'object') return null;
  const values = ['left', 'top', 'right', 'bottom'].map((k) => crop[k]);
  if (!values.every(Number.isFinite)) return null;
  let [left, top, right, bottom] = values.map((v) => clamp(v, 0, 1));
  if (right - left < MIN_CROP_FRACTION) {
    const mid = clamp((left + right) / 2, MIN_CROP_FRACTION / 2, 1 - MIN_CROP_FRACTION / 2);
    left = mid - MIN_CROP_FRACTION / 2; right = mid + MIN_CROP_FRACTION / 2;
  }
  if (bottom - top < MIN_CROP_FRACTION) {
    const mid = clamp((top + bottom) / 2, MIN_CROP_FRACTION / 2, 1 - MIN_CROP_FRACTION / 2);
    top = mid - MIN_CROP_FRACTION / 2; bottom = mid + MIN_CROP_FRACTION / 2;
  }
  if (left <= 0 && top <= 0 && right >= 1 && bottom >= 1) return null;
  return { left, top, right, bottom };
};

export const referenceCrop = (node) => normalizeCrop(node?.crop);

// Displayed quad size + centre offset (quad-local metres) after crop.
export const referenceDisplaySize = (node) => {
  const width = Math.abs(node?.width ?? 0);
  const height = Math.abs(referenceHeight(node) || 0);
  const crop = referenceCrop(node);
  if (!crop) return { width, height, offsetX: 0, offsetY: 0, crop: null };
  return {
    width: width * (crop.right - crop.left),
    height: height * (crop.bottom - crop.top),
    offsetX: ((crop.left + crop.right) / 2 - 0.5) * width,
    offsetY: (0.5 - (crop.top + crop.bottom) / 2) * height,
    crop,
  };
};

// Texture UV for a quad corner (u,v in 0..1, v from bottom),
// honouring crop (display fractions) and flips.
export const referenceUV = (node, u, v) => {
  const crop = referenceCrop(node);
  const displayU = crop ? crop.left + u * (crop.right - crop.left) : u;
  const displayV = crop ? (1 - crop.bottom) + v * (crop.bottom - crop.top) : v;
  return [
    node?.flipH ? 1 - displayU : displayU,
    node?.flipV ? 1 - displayV : displayV,
  ];
};

// Source-pixel rectangle for baking a crop: display fractions map
// back through the flips into image coordinates.
export const cropSourceRect = (crop, flipH, flipV, widthPx, heightPx) => {
  const c = normalizeCrop(crop);
  if (!c) return { x: 0, y: 0, width: widthPx, height: heightPx };
  const left = flipH ? 1 - c.right : c.left;
  const top = flipV ? 1 - c.bottom : c.top;
  const x = Math.round(left * widthPx);
  const y = Math.round(top * heightPx);
  return {
    x, y,
    width: Math.max(1, Math.round((c.right - c.left) * widthPx)),
    height: Math.max(1, Math.round((c.bottom - c.top) * heightPx)),
  };
};

// Node fields after Apply Crop: new width/aspect for the cropped
// image and a bakedPosition shifted to the cropped quad's centre,
// so world appearance is unchanged and crop clears to uncropped.
export const appliedCropFields = (node, aspect) => {
  const display = referenceDisplaySize(node);
  const rotation = compose([0, 0, 0], node?.bakedRotationDeg ?? [0, 0, 0]);
  const offset = transformPoint(rotation, [display.offsetX, display.offsetY, 0]);
  const baked = node?.bakedPosition ?? [0, 0, 0];
  return {
    width: display.width,
    aspect: Number.isFinite(aspect) && aspect > 0
      ? aspect : display.width / display.height,
    bakedPosition: baked.map((value, axis) => value + offset[axis]),
    crop: null,
  };
};

// The image quad's transform inside the node (identity unless
// Apply Transforms baked the node's position/rotation into it).
export const referencePlaneMatrix = (node) => compose(
  node?.bakedPosition ?? [0, 0, 0],
  node?.bakedRotationDeg ?? [0, 0, 0],
);

// Quad corners in node-local space (baked transform included),
// counter-clockwise from bottom-left as seen from the front.
export const referenceCorners = (node) => {
  const matrix = referencePlaneMatrix(node);
  const display = referenceDisplaySize(node);
  const halfWidth = display.width / 2;
  const halfHeight = display.height / 2;
  return [
    [-halfWidth, -halfHeight], [halfWidth, -halfHeight],
    [halfWidth, halfHeight], [-halfWidth, halfHeight],
  ].map(([x, y]) => transformPoint(
    matrix, [x + display.offsetX, y + display.offsetY, 0],
  ));
};

// Quad centre in node-local space (baked offset + crop offset).
export const referenceCenter = (node) => {
  const display = referenceDisplaySize(node);
  return transformPoint(
    referencePlaneMatrix(node), [display.offsetX, display.offsetY, 0],
  );
};

// Placement for a newly added plane: height = 90% of the active
// pane's visible height (a margin so nothing clips at the pane
// edges), centered on that pane's view center projected onto the
// facing plane through the origin — the view-normal coordinate is
// zeroed, the two in-plane world coordinates are kept as-is (they
// are world coords, so no sign flips: e.g. in the right view the
// plane sits at the center's world Z and reads centered on screen).
// Width clamps to 0.5–50m; when clamped, height follows the aspect.
const VIEW_NORMAL_AXIS = { front: 2, rear: 2, right: 0, left: 0, top: 1 };

export const fitReference = ({ view, viewHeight, center, aspect } = {}) => {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const safeHeight = Number.isFinite(viewHeight) && viewHeight > 0 ? viewHeight : 9;
  const width = clamp(0.9 * safeHeight * safeAspect, 0.5, 50);
  const position = [0, 1, 2].map((axis) => (
    Number.isFinite(center?.[axis]) ? center[axis] : 0
  ));
  position[VIEW_NORMAL_AXIS[view] ?? 2] = 0; // perspective/unknown face front
  return { width, height: width / safeAspect, position };
};

// Whether a viewport click may select/drag this plane: Object mode
// only (Vertex/Edge/Face clicks pass through to the model), never
// when locked (clicks pass through; unlock via the outliner) or
// hidden, and not in perspective panes it opts out of.
export const isReferencePickable = (node, {
  mode = 'object', perspective = false, visibility = null,
  locked = null,
} = {}) => (
  node?.kind === 'reference'
  && mode === 'object'
  // Ghost/Off planes pass viewport clicks through (like locked);
  // `visibility`/`locked` let the caller pass the effective
  // (ancestor-combined) state, defaulting to the node's own — a
  // plane inside a locked group is unpickable like a locked one.
  && (visibility ?? nodeVisibility(node)) === 'on'
  && (locked ?? node.locked) !== true
  && !(perspective && node.showInPerspective === false)
);

// Pixel size from a PNG/JPEG data URL header, or null. Lets legacy
// per-view references (which stored no aspect) migrate with the
// image's real aspect ratio without needing DOM image loading.
export const imageSizeFromDataUrl = (dataUrl) => {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)/.exec(dataUrl ?? '');
  if (!match) return null;
  let bytes;
  try {
    const binary = atob(match[2].slice(0, 65536));
    bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  const u32be = (at) => (bytes[at] * 2 ** 24 + bytes[at + 1] * 2 ** 16
    + bytes[at + 2] * 256 + bytes[at + 3]);
  const u16be = (at) => bytes[at] * 256 + bytes[at + 1];
  if (match[1] === 'png') {
    // IHDR is the first chunk: width/height are big-endian u32 at 16/20.
    if (bytes.length < 24 || u32be(12) !== 0x49484452) return null; // 'IHDR'
    return { width: u32be(16), height: u32be(20) };
  }
  // JPEG: walk segments to a Start-Of-Frame marker (C0–CF except
  // C4/C8/CC); height/width follow the precision byte.
  let at = 2;
  while (at + 9 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: u16be(at + 7), height: u16be(at + 5) };
    }
    at += 2 + u16be(at + 2);
  }
  return null;
};

export const aspectFromDataUrl = (dataUrl) => {
  const size = imageSizeFromDataUrl(dataUrl);
  return size && size.height > 0 ? size.width / size.height : 1;
};
