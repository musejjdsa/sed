// Per-pane rendering modes: how a pane draws object faces.
//   rendered  — lit/shaded faces (MeshStandardMaterial) + edges
//   solids    — flat unlit face fill in the object colour + edges,
//               the classic CAD "shaded solid" read (clear in ortho)
//   wireframe — no face fill, edges only; picking still tests the
//               (invisible) face geometry, so vertex/edge/face
//               selection and dragging keep working
// Pure data + normalization only — three-view.js turns a mode into
// materials, view-pane.js offers the toggle buttons, modeler-app persists
// the choice per pane alongside the layout. Unit-tested in
// tests/render-modes.test.js.

export const RENDER_MODES = ['rendered', 'solids', 'wireframe'];

export const RENDER_MODE_DEFS = {
  rendered: { label: 'Rendered' },
  solids: { label: 'Solids' },
  wireframe: { label: 'Wireframe' },
};

// Defaults by pane position (0–2 stacked left, 3 large right): the
// ortho panes start as flat Solids, the large Perspective pane starts
// Rendered. A pane keeps its mode when its view type changes — the
// mode belongs to the pane, not the view.
export const DEFAULT_RENDER_MODES = Object.freeze([
  'solids', 'solids', 'solids', 'rendered',
]);

export const isRenderMode = (mode) => RENDER_MODES.includes(mode);

// Validate/normalize render modes from storage (or anywhere
// untrusted). Missing/invalid entries — including layouts saved
// before render modes existed — fall back to that pane's default.
export const normalizeRenderModes = (raw) => DEFAULT_RENDER_MODES.map(
  (fallback, i) => (isRenderMode(raw?.[i]) ? raw[i] : fallback),
);
