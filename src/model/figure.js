// Human scale figures: scene nodes of kind 'figure' — a flat 2D
// silhouette sprite (adult / child) that always faces the viewer
// (cylindrical billboard, like a 2.5D DOOM sprite) so a space can
// be judged against a person of known height. Pure model code:
// no Three.js, no DOM. The view (three-view.js) turns the outline
// below into fill + border geometry per pane and re-aims it at
// that pane's camera on every render.
//
// Node position is the ground point between the feet; the figure
// stands upright (+Y) from there whatever its rotationDeg says
// (rotation is kept for transform round-trips but the billboard
// ignores it). Height is the one size field; width follows the
// variant's proportions. Figures are scale references, not
// solids: they never collide in Walkthrough and are excluded
// from GLB export, like reference planes.

import {
  normalizeNodeVisibility, nodeVisibility,
} from './visibility.js';

export const FIGURE_VARIANTS = ['adult', 'child'];

// Default heights: adult male 5'11" = 71in, child 4'8" = 56in.
export const FIGURE_DEFAULT_HEIGHTS = {
  adult: 71 * 0.0254, // 1.8034 m
  child: 56 * 0.0254, // 1.4224 m
};

export const FIGURE_MIN_HEIGHT = 0.1;
export const FIGURE_MAX_HEIGHT = 10;

// Silhouette proportions per variant, as fractions of height.
// The child is not a scaled adult: head is ~1/5.5 of height
// (adult ~1/7.5), shoulders narrower relative to the head, legs
// shorter (crotch lower), hands end higher on the thigh.
const PROPORTIONS = {
  adult: {
    headHalfWidth: 0.052, chinY: 0.868, neckHalfWidth: 0.028,
    neckY: 0.848, shoulderX: 0.126, shoulderY: 0.826,
    armOuterX: 0.138, elbowY: 0.585, wristY: 0.462,
    handOuterX: 0.124, handBottomY: 0.372, handInnerX: 0.090,
    hipX: 0.104, hipY: 0.495, kneeOuterX: 0.088, kneeY: 0.272,
    ankleOuterX: 0.064, ankleY: 0.062, footOuterX: 0.076,
    footInnerX: 0.014, ankleInnerX: 0.028, calfInnerX: 0.038,
    kneeInnerX: 0.034, thighInnerX: 0.030, crotchY: 0.478,
    armLineX: 0.094, armLineTopY: 0.806,
    // Plan (top/bottom) view, fractions of height: shoulder
    // depth front-to-back and foot length heel-to-toe.
    shoulderDepthHalf: 0.066, footLength: 0.152,
  },
  child: {
    headHalfWidth: 0.070, chinY: 0.818, neckHalfWidth: 0.032,
    neckY: 0.798, shoulderX: 0.116, shoulderY: 0.772,
    armOuterX: 0.128, elbowY: 0.545, wristY: 0.438,
    handOuterX: 0.116, handBottomY: 0.352, handInnerX: 0.084,
    hipX: 0.100, hipY: 0.455, kneeOuterX: 0.086, kneeY: 0.238,
    ankleOuterX: 0.064, ankleY: 0.056, footOuterX: 0.078,
    footInnerX: 0.012, ankleInnerX: 0.026, calfInnerX: 0.038,
    kneeInnerX: 0.034, thighInnerX: 0.030, crotchY: 0.420,
    armLineX: 0.086, armLineTopY: 0.750,
    shoulderDepthHalf: 0.062, footLength: 0.140,
  },
};

export const figureVariant = (node) => (
  FIGURE_VARIANTS.includes(node?.variant) ? node.variant : 'adult'
);

export const figureProportions = (variant) => (
  PROPORTIONS[FIGURE_VARIANTS.includes(variant) ? variant : 'adult']
);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Fill defaults and sanitize a figure node's fields in place
// (imported/hand-edited JSON may be missing or out of range).
export const normalizeFigure = (node) => {
  node.variant = figureVariant(node);
  node.height = Number.isFinite(node.height) && node.height > 0
    ? clamp(node.height, FIGURE_MIN_HEIGHT, FIGURE_MAX_HEIGHT)
    : FIGURE_DEFAULT_HEIGHTS[node.variant];
  node.locked = node.locked === true;
  normalizeNodeVisibility(node);
  if (!Array.isArray(node.position)) node.position = [0, 0, 0];
  if (!Array.isArray(node.rotationDeg)) node.rotationDeg = [0, 0, 0];
  // Figures are never boolean modifiers or targets.
  delete node.maskFor;
  delete node.intersectFor;
  return node;
};

// Overall sprite width (shoulder/arm span) for a height: the
// outline's widest x is the outer arm, so width is derived from
// the same proportions the silhouette is drawn with.
export const figureWidth = (node) => {
  const p = figureProportions(figureVariant(node));
  const height = Number.isFinite(node?.height) && node.height > 0
    ? node.height : FIGURE_DEFAULT_HEIGHTS[figureVariant(node)];
  return 2 * p.armOuterX * height;
};

// Silhouette outline as [x, y] points in height units (x centred
// on 0, y 0 at the feet to 1 at the crown), counter-clockwise
// from the crown down the figure's left side (viewer's right is
// mirrored back up). One simple polygon: head, neck, shoulder,
// arm hanging at the side to the hand, in to the hip, down the
// outer leg to the foot, up the inner leg to the crotch notch,
// then mirrored. The arms read as arms from the inner arm detail
// lines (figureDetailLines) since the silhouette merges arm and
// torso where they touch.
export const figureOutline = (variant) => {
  const p = figureProportions(variant);
  const headTopY = 1;
  const headSideY = (headTopY + p.chinY) / 2 + 0.012;
  const jawX = p.headHalfWidth * 0.72;
  const half = [
    [0, headTopY],
    [p.headHalfWidth * 0.62, headTopY - 0.012],
    [p.headHalfWidth, headSideY],
    [p.headHalfWidth * 0.94, p.chinY + 0.028],
    [jawX, p.chinY],
    [p.neckHalfWidth, p.chinY - 0.006],
    [p.neckHalfWidth, p.neckY],
    [p.shoulderX * 0.72, p.shoulderY + 0.018],
    [p.shoulderX, p.shoulderY],
    [p.armOuterX, p.shoulderY - 0.055],
    [p.armOuterX, p.elbowY + 0.09],
    [p.armOuterX * 0.97, p.elbowY],
    [p.handOuterX + 0.006, p.wristY],
    [p.handOuterX, p.handBottomY + 0.045],
    [p.handOuterX * 0.92, p.handBottomY],
    [p.handInnerX, p.handBottomY + 0.012],
    [p.handInnerX - 0.004, p.hipY + 0.045],
    [p.hipX, p.hipY],
    [p.hipX * 0.94, p.hipY - 0.11],
    [p.kneeOuterX, p.kneeY + 0.045],
    [p.kneeOuterX * 0.92, p.kneeY],
    [p.ankleOuterX + 0.008, 0.16],
    [p.ankleOuterX, p.ankleY],
    [p.footOuterX, 0.018],
    [p.footOuterX, 0],
    [p.footInnerX, 0],
    [p.footInnerX, 0.022],
    [p.ankleInnerX, p.ankleY + 0.01],
    [p.calfInnerX, 0.17],
    [p.kneeInnerX, p.kneeY - 0.02],
    [p.thighInnerX, p.crotchY - 0.09],
    [0, p.crotchY],
  ];
  const mirrored = half.slice(1, -1).reverse()
    .map(([x, y]) => [-x, y]);
  return [...half, ...mirrored];
};

// Inner detail polylines ([x, y] height units): the inner edge
// of each hanging arm, from armpit to wrist, so the arms read
// against the torso inside the silhouette.
export const figureDetailLines = (variant) => {
  const p = figureProportions(variant);
  const arm = (sign) => [
    [sign * p.armLineX, p.armLineTopY],
    [sign * (p.armLineX - 0.004), p.elbowY + 0.04],
    [sign * (p.handInnerX - 0.002), p.wristY + 0.01],
  ];
  return [arm(1), arm(-1)];
};

// Outline/detail points scaled to metres for a node: local
// sprite space, x across, y up from the feet, z = 0.
export const figureOutlineMetres = (node) => {
  const height = normalizeFigure({ ...node }).height;
  return figureOutline(figureVariant(node))
    .map(([x, y]) => [x * height, y * height]);
};

export const figureDetailLinesMetres = (node) => {
  const height = normalizeFigure({ ...node }).height;
  return figureDetailLines(figureVariant(node))
    .map((line) => line.map(([x, y]) => [x * height, y * height]));
};

// Plan-view (Top/Bottom) representation in metres, local XZ
// around the feet point: what a person reads as from directly
// above or below — a shoulders ellipse (arm span across,
// shoulder depth front-to-back), the head as a centred circle
// inside it, and two feet marks under the hips. The billboard
// has no facing, so the plan is symmetric front-to-back: feet
// are centred on z = 0 and peek out past the shoulder depth
// heel and toe alike; viewed from below the same drawing reads
// mirrored, which symmetry makes identical. Child proportions
// carry over (relatively bigger head, shorter feet). Each part
// is { center: [x, z], radiusX, radiusZ, outline: [[x, z]…] }.
const ellipseOutline = (center, radiusX, radiusZ, segments = 40) => (
  Array.from({ length: segments }, (_, i) => {
    const angle = (i / segments) * Math.PI * 2;
    return [
      center[0] + Math.cos(angle) * radiusX,
      center[1] + Math.sin(angle) * radiusZ,
    ];
  })
);

const planPart = (center, radiusX, radiusZ, segments) => ({
  center, radiusX, radiusZ,
  outline: ellipseOutline(center, radiusX, radiusZ, segments),
});

export const figurePlanParts = (node) => {
  const p = figureProportions(figureVariant(node));
  const height = normalizeFigure({ ...node }).height;
  const footCenterX = ((p.footInnerX + p.footOuterX) / 2) * height;
  const footRadiusX = ((p.footOuterX - p.footInnerX) / 2) * height;
  const footRadiusZ = (p.footLength / 2) * height;
  return {
    shoulders: planPart(
      [0, 0], p.armOuterX * height, p.shoulderDepthHalf * height, 48,
    ),
    head: planPart(
      [0, 0], p.headHalfWidth * height, p.headHalfWidth * height, 32,
    ),
    feet: [
      planPart([-footCenterX, 0], footRadiusX, footRadiusZ, 24),
      planPart([footCenterX, 0], footRadiusX, footRadiusZ, 24),
    ],
  };
};

// Cylindrical billboard basis for a figure at world `feet`
// seen from world `cameraPosition`: the sprite plane contains
// world +Y and faces the camera horizontally (DOOM-style — it
// never tilts up/down with the camera). Returns { right, up,
// forward, yaw } where forward points from the figure toward
// the camera, right is the sprite's local +X in world space,
// and yaw is the Y rotation that aims local +Z along forward.
// A camera (nearly) overhead — the Top view — has no horizontal
// direction; `topDown` flags that so the view can draw the
// plan drawing instead of a degenerate sliver.
export const figureBillboardBasis = (feet, cameraPosition) => {
  const dx = (cameraPosition?.[0] ?? 0) - (feet?.[0] ?? 0);
  const dz = (cameraPosition?.[2] ?? 0) - (feet?.[2] ?? 0);
  const length = Math.hypot(dx, dz);
  if (!(length > 1e-9)) {
    return {
      right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1],
      yaw: 0, topDown: true,
    };
  }
  const forward = [dx / length + 0, 0, dz / length + 0];
  // right = up × forward, so local +X reads screen-right.
  const right = [forward[2] + 0, 0, -forward[0] + 0];
  return {
    right,
    up: [0, 1, 0],
    forward,
    yaw: Math.atan2(forward[0], forward[2]),
    topDown: false,
  };
};

// Whether a viewport click may select/drag this figure: Object
// mode only (element modes pass through to the model, like
// reference planes), never when locked or not On. `visibility` /
// `locked` let the caller pass effective (ancestor-combined)
// state, defaulting to the node's own.
export const isFigurePickable = (node, {
  mode = 'object', visibility = null, locked = null,
} = {}) => (
  node?.kind === 'figure'
  && mode === 'object'
  && (visibility ?? nodeVisibility(node)) === 'on'
  && (locked ?? node.locked) !== true
);
