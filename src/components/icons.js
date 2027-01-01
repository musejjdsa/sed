// Inline SVG icons (24×24 viewBox, currentColor) for the pane-header
// toggle buttons and the edit-mode buttons. Kept in one place so the
// icon language stays consistent: render-style icons are one cube
// drawn three ways, mode icons are a cube / dotted
// box / highlighted edge / filled face.

const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${body}</svg>`;

// Isometric cube faces: top, left (front), right.
const CUBE_FACES = {
  top: '12,3 20,7.5 12,12 4,7.5',
  left: '4,7.5 12,12 12,21 4,16.5',
  right: '20,7.5 20,16.5 12,21 12,12',
};
const CUBE_OUTLINE = '12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5';

const cubeFaces = (opacities) => Object.entries(CUBE_FACES)
  .map(([face, points]) => `<polygon points="${points}" fill="currentColor" fill-opacity="${opacities[face]}"/>`)
  .join('');

const cubeEdges = (width = 1.6) => `
  <polygon points="${CUBE_OUTLINE}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linejoin="round"/>
  <path d="M4 7.5 12 12 20 7.5M12 12v9" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linejoin="round"/>`;

export const RENDER_MODE_ICONS = {
  // Lit cube: three face tones.
  rendered: svg(`${cubeFaces({ top: 0.95, left: 0.55, right: 0.25 })}${cubeEdges(1.2)}`),
  // Flat solid: one uniform fill.
  solids: svg(`<polygon points="${CUBE_OUTLINE}" fill="currentColor" fill-opacity="0.85"/>${cubeEdges(1.2)}`),
  // Wireframe: edges only, no fill.
  wireframe: svg(cubeEdges(1.6)),
};

export const PANE_ACTION_ICONS = {
  'zoom-in': svg(`
    <circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/>
    <path d="M15 15l5 5M10.5 7.5v6M7.5 10.5h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`),
  'zoom-out': svg(`
    <circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/>
    <path d="M15 15l5 5M7.5 10.5h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`),
  frame: svg(`
    <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="9.5" y="9.5" width="5" height="5" fill="currentColor"/>`),
};

// Pane grid toggle: floor grid in perspective (trapezoid rows
// converging, centre axis stronger).
export const GRID_ICON = svg(`
  <path d="M3 20h18M5.5 15h13M8 10.5h8M12 5v15M7 20L10.5 5M17 20L13.5 5"
    fill="none" stroke="currentColor" stroke-width="1.5"
    stroke-linecap="round" stroke-linejoin="round"/>`);

// Walkthrough Play button (top bar): play triangle in a ring.
export const PLAY_ICON = svg(`
  <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <path d="M10 8l6 4-6 4z" fill="currentColor"/>`);

// Outliner icons: image frame (reference rows), eye / ghost-eye /
// eye-off (tri-state visibility), padlock closed / open (locked).
export const REFERENCE_ICON = svg(`
  <rect x="3" y="5" width="18" height="14" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <circle cx="8.5" cy="10" r="1.8" fill="currentColor"/>
  <path d="M4 17l5-4.5 3.5 3L16 12l4 3.5" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linejoin="round"/>`);

// Human scale figure rows: standing person outline.
export const FIGURE_ICON = svg(`
  <circle cx="12" cy="4.6" r="2.4" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <path d="M12 7.4v5.2M7.6 9.2 12 8.2l4.4 1M9.4 21l1.7-8.4h1.8L14.6 21"
    fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round"/>`);

export const EYE_ICON = svg(`
  <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"
    fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
  <circle cx="12" cy="12" r="3" fill="currentColor"/>`);

// Ghost visibility: dashed eye outline, half pupil — present but
// faint, distinct from both On (solid) and Off (slashed).
export const EYE_GHOST_ICON = svg(`
  <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"
    fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-dasharray="3 2.4" stroke-linejoin="round"/>
  <path d="M12 9a3 3 0 0 1 0 6Z" fill="currentColor" fill-opacity="0.55"/>`);

export const EYE_OFF_ICON = svg(`
  <path d="M4 5l16 14M9.9 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.2 3.6M6.1 8A16.4 16.4 0 0 0 2.5 12S6 18 12 18c1.2 0 2.3-.3 3.3-.7"
    fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`);

export const LOCK_ICON = svg(`
  <rect x="5.5" y="10.5" width="13" height="9.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <circle cx="12" cy="15.2" r="1.7" fill="currentColor"/>`);

export const UNLOCK_ICON = svg(`
  <rect x="5.5" y="10.5" width="13" height="9.5" fill="none" stroke="currentColor" stroke-width="1.8"/>
  <path d="M8.5 10.5V8a3.5 3.5 0 0 1 6.9-.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
  <circle cx="12" cy="15.2" r="1.7" fill="currentColor"/>`);

// Edit-mode icons. Vertex dot radius 1.7 in the 24-unit viewBox
// (~2.3px at the 16px render size), matching the dot used for the
// Vertex mode icon Sampson referenced.
const VERTEX_DOT_R = 2;

export const MODE_ICONS = {
  // 3D rotated (isometric) cube, lightly shaded.
  object: svg(`${cubeFaces({ top: 0.4, left: 0.7, right: 0.2 })}${cubeEdges()}`),
  // Box outline with a dot at each corner.
  vertex: svg(`
    <rect x="6" y="6" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6"/>
    ${[[6, 6], [18, 6], [18, 18], [6, 18]]
      .map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="${VERTEX_DOT_R}" fill="currentColor"/>`)
      .join('')}`),
  // Box with one edge highlighted and its end vertices dotted.
  edge: svg(`
    <rect x="5" y="5" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-opacity="0.55"/>
    <path d="M5 19h14" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
    <circle cx="5" cy="19" r="${VERTEX_DOT_R}" fill="currentColor"/>
    <circle cx="19" cy="19" r="${VERTEX_DOT_R}" fill="currentColor"/>`),
  // Filled face.
  face: svg(`
    <rect x="5" y="5" width="14" height="14" fill="currentColor" fill-opacity="0.55"
      stroke="currentColor" stroke-width="1.6"/>`),
};

// Transform gizmo icons: four-way move arrows, circular rotate
// arrow, scale square with corner handle, plain select cursor.
export const GIZMO_ICONS = {
  select: svg(`
    <path d="M6 3l13 9-7.5 1.5L8 21z" fill="currentColor"/>`),
  move: svg(`
    <path d="M12 2v20M2 12h20M12 2l-3 4h6zM12 22l-3-4h6zM2 12l4-3v6zM22 12l-4-3v6z"
      fill="currentColor" stroke="currentColor" stroke-width="1.6"
      stroke-linejoin="round"/>`),
  rotate: svg(`
    <path d="M20 12a8 8 0 1 1-2.3-5.6" fill="none" stroke="currentColor"
      stroke-width="2" stroke-linecap="round"/>
    <path d="M20.5 2.5v5h-5z" fill="currentColor"/>`),
  scale: svg(`
    <rect x="4" y="10" width="10" height="10" fill="none" stroke="currentColor"
      stroke-width="1.8"/>
    <path d="M14 10L21 3M15 3h6v6" fill="none" stroke="currentColor"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    <rect x="17.5" y="6.5" width="4" height="4" fill="currentColor"/>`),
};
