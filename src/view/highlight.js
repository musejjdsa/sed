// Selected / hover / unselected element appearance (pure, tested).
//
// One scheme across vertex, edge and face overlays:
//   unselected     normal edge line / pale vertex dot / no face fill
//   hover          pale highlight (#ffe1b0), edges at normal width
//   selected       strong accent (#ffb454, the --sed-accent token)
//                  plus a marker: ringed vertex dot, edge endpoint
//                  dots, face outline
//   selected+hover selected treatment, brightened — selection
//                  always wins over hover so a selected element
//                  never drops back to looking merely hovered.
//
// The accent is reserved for the selected *element* (or, in Object
// mode, the selected object). Unselected edges keep the default
// dark colour over Rendered/Solids fills — accenting or lightening
// the owner's other edges made a selected edge indistinguishable
// from its unselected neighbours. Wireframe has no fill behind its
// lines and the viewport is dark, so there unselected edges use a
// subdued slate instead; visibility wins over the dark rule there.
// Ghost modifiers keep their tint in both cases (mask magenta,
// Intersection mint).

export const ACCENT = '#ffb454'; // --sed-accent
export const HOVER = '#ffe1b0'; // pale tint of the accent
export const SELECTED_HOVER = '#ffd27a'; // accent, brightened
export const BASE_VERTEX = '#dbe4f5';
export const DARK_EDGE = '#14181f';
export const WIREFRAME_EDGE = '#8fa3c8'; // medium slate, readable on dark
export const MASK_TINT = '#ff5fd2'; // masks read magenta in Solids/Wireframe
export const INTERSECTION_TINT = '#2ee6a8'; // Intersection volumes read mint

// Draw layering for the transparent pass (three-view.js). Ordinary
// object edges are transparent materials solely so they can sit in
// this ordering: above the grid (grid-aligned edges must not be
// painted over by coplanar grid lines), above 'behind' reference
// planes, and below 'front' reference planes and the overlays.
export const RENDER_ORDER = Object.freeze({
  behindReference: -2,
  grid: -1,
  normalReference: 1,
  modelEdges: 2,
  visibilityGhostFace: 3,
  visibilityGhostEdges: 4,
  ghostFace: 5,
  ghostEdges: 6,
  frontReference: 7,
  normals: 7,
  faceHighlight: 8,
  elementHighlight: 9,
  elementDots: 10,
  gizmo: 20, // transform gizmo: depthTest off, always on top
  pivot: 21, // custom pivot marker: above the gizmo it centres
  perspectiveCamera: 19, // camera frustum/marker/label in ortho panes
  walkPlayer: 18, // walkthrough player box in the other panes
});

// Depth treatment for element overlay lines/dots (hover + selected
// edge, face outline, endpoint/vertex dots). The overlay geometry
// is EXACTLY coplanar with the model edge it redraws, so two
// things must hold or the dark model edge paints over the
// highlight intermittently (seen in Rendered Perspective):
//   1. transparent: true — otherwise the overlay draws in the
//      opaque pass, BEFORE the transparent model edges, and the
//      dark edge redraws over it at equal depth.
//   2. depthFunc LessEqual + renderOrder above modelEdges — the
//      highlight is drawn after the model edge and passes the
//      depth test at exactly equal depth, winning the tie.
// depthWrite stays off so overlays never occlude each other.
// Occlusion is preserved: in Solids/Rendered the depth test still
// hides a highlight behind an opaque face (strictly nearer depth
// wins); Wireframe has no face depth, so it draws on top there.
export const overlayDepthSettings = (renderMode) => ({
  transparent: true,
  depthWrite: false,
  depthTest: renderMode !== 'wireframe',
  depthFunc: 'less-equal',
});

export const elementVisualState = (selected, hovered) => {
  if (selected && hovered) return 'selected-hover';
  if (selected) return 'selected';
  if (hovered) return 'hover';
  return 'unselected';
};

const isSelectedState = (state) =>
  state === 'selected' || state === 'selected-hover';

// Style descriptor for one element overlay. three-view.js turns
// these into Three materials; keeping the decisions here makes
// the scheme unit-testable without a renderer.
export const elementStyle = (kind, state) => {
  const selected = isSelectedState(state);
  const color = state === 'selected-hover'
    ? SELECTED_HOVER
    : selected
      ? ACCENT
      : state === 'hover'
        ? HOVER
        : null;
  if (kind === 'vertex') {
    return {
      color: color ?? BASE_VERTEX,
      // Screen-space dot diameter (px). Selected dots also get a
      // ring (drawn via a ring texture in three-view.js).
      size: selected ? 13 : state === 'hover' ? 11 : 9,
      ring: selected,
    };
  }
  if (kind === 'edge') {
    return {
      color, // null = no overlay; the normal edge line shows
      endpointDots: selected,
      endpointSize: state === 'selected-hover' ? 11 : 9,
    };
  }
  if (kind === 'face') {
    return {
      color,
      opacity: state === 'selected-hover'
        ? 0.55
        : selected
          ? 0.45
          : state === 'hover'
            ? 0.25
            : 0,
      outline: selected,
    };
  }
  return { color };
};

// Edge-on face hover (picked by screen proximity) needs to read
// bolder than an ordinary hover so the sliver is findable, but it
// must stay in the hover family — previously it used the accent
// at higher opacity than a selected face, so hover out-shouted
// selection. Pale fill, stronger, plus a pale outline.
export const edgeOnHoverStyle = () => ({
  color: HOVER,
  opacity: 0.4,
  outline: true,
});

// Object/reference pre-highlight: hovering a whole item (Object
// mode, or an object body in an element mode) redraws its edges /
// border in the pale hover family — the same read as a hovered
// element, so "this is what a click selects" looks identical in
// every mode. A selected item brightens instead of dropping to
// pale, matching selected+hover elements.
export const objectHoverStyle = (selected) => ({
  color: selected ? SELECTED_HOVER : HOVER,
  opacity: 1,
});

// Colour for an object's ordinary edge lines. Only a selected
// object in Object mode gets accent edges (that IS the selection
// indication there); a selected element's owner and every other
// unselected edge stay the default dark colour over fills, or
// subdued slate in Wireframe where dark-on-dark was indiscernible.
// Ghost modifiers keep their tint.
export const objectEdgeColor = ({
  selected, ghost = false, ghostTint = MASK_TINT,
  mode = 'object', renderMode = 'rendered',
}) => {
  if (selected && mode === 'object') return ACCENT;
  if (ghost) return ghostTint;
  return renderMode === 'wireframe' ? WIREFRAME_EDGE : DARK_EDGE;
};
