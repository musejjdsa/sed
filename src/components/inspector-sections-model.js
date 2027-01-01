// Pure inspector-section model: which collapsible sections the
// inspector shows and which start collapsed. No DOM here —
// inspector-panel.js renders the sections and modeler-app
// persists the collapsed ids with the layout (editor state,
// never scene JSON/autosave), like outliner collapse.

export const INSPECTOR_SECTIONS = Object.freeze([
  Object.freeze({ id: 'transform', label: 'Transform' }),
  Object.freeze({ id: 'dimensions', label: 'Dimensions' }),
  Object.freeze({ id: 'area', label: 'Area' }),
  Object.freeze({ id: 'material', label: 'Material' }),
  Object.freeze({ id: 'texture', label: 'Texture' }),
  Object.freeze({ id: 'visibility', label: 'Visibility' }),
  Object.freeze({ id: 'segments', label: 'Segments' }),
  Object.freeze({ id: 'reference', label: 'Reference' }),
  Object.freeze({ id: 'figure', label: 'Figure' }),
  Object.freeze({ id: 'library', label: 'Library Item' }),
  Object.freeze({ id: 'mask', label: 'Mask / Intersection' }),
  Object.freeze({ id: 'actions', label: 'Actions' }),
  Object.freeze({ id: 'pivot', label: 'Pivot' }),
]);

const SECTION_IDS = new Set(INSPECTOR_SECTIONS.map(({ id }) => id));

// Defaults: the everyday sections (Transform, Dimensions,
// Material, Visibility) and the selection-specific ones
// (Segments, Reference, Actions) start open — they are why the
// inspector is showing that selection. Pivot is long and
// occasional, and Mask is niche, so both start collapsed.
export const DEFAULT_COLLAPSED_INSPECTOR_SECTIONS = Object.freeze([
  'mask', 'pivot',
]);

export const isInspectorSectionId = (id) => SECTION_IDS.has(id);

// Validate collapsed ids from storage (or anywhere untrusted):
// unknown/duplicate/non-string entries drop, order follows the
// canonical section order. A missing/non-array value means the
// defaults (layouts saved before sections existed); an explicit
// empty array means the user opened everything.
export const normalizeCollapsedInspectorSections = (raw) => {
  if (!Array.isArray(raw)) return [...DEFAULT_COLLAPSED_INSPECTOR_SECTIONS];
  const wanted = new Set(raw.filter((id) => SECTION_IDS.has(id)));
  return INSPECTOR_SECTIONS
    .map(({ id }) => id)
    .filter((id) => wanted.has(id));
};

export const isInspectorSectionCollapsed = (collapsedIds, id) => (
  normalizeCollapsedInspectorSections(collapsedIds).includes(id)
);

// Flip one section, returning a new canonical-order list.
// Unknown ids are a no-op (normalized copy back).
export const toggleInspectorSection = (collapsedIds, id) => {
  const collapsed = normalizeCollapsedInspectorSections(collapsedIds);
  if (!SECTION_IDS.has(id)) return collapsed;
  return normalizeCollapsedInspectorSections(
    collapsed.includes(id)
      ? collapsed.filter((entry) => entry !== id)
      : [...collapsed, id],
  );
};
