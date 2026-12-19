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
// mode, the selected object). In an element mode the owning
// object's remaining edges go pale instead of accent — accenting
// every edge of the owner made a selected edge indistinguishable
// from its unselected neighbours.

export const ACCENT = '#ffb454'; // --sed-accent
export const HOVER = '#ffe1b0'; // pale tint of the accent
export const SELECTED_HOVER = '#ffd27a'; // accent, brightened
export const OWNER_EDGE = '#e8eefc'; // element-mode owner edges
export const BASE_VERTEX = '#dbe4f5';
export const DARK_EDGE = '#14181f';
export const MASK_TINT = '#ff5fd2'; // masks read magenta in Solids/Wireframe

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

// Colour for an object's ordinary edge lines. Returns null when
// the caller should derive it from the node colour (unselected
// Wireframe edges are the node colour lightened).
export const objectEdgeColor = ({
  selected, ghost = false, mode = 'object', renderMode = 'rendered',
}) => {
  if (selected && mode === 'object') return ACCENT;
  if (ghost) return MASK_TINT;
  if (selected) return OWNER_EDGE; // element mode: accent is the element's
  return renderMode === 'wireframe' ? null : DARK_EDGE;
};
