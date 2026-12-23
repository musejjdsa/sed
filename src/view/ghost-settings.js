// Pure ghost-presentation settings (All Preferences >
// Appearance): how Ghost-visibility nodes draw — faint fill
// opacity, ghost colour, outline-only vs faint fill, and edge
// opacity. No Three/DOM here — three-view.js consumes the
// normalized settings, preferences-dialog.js edits them,
// layout.js persists them with the rest of the layout prefs.

export const DEFAULT_GHOST_SETTINGS = Object.freeze({
  // Fill opacity (multiplies a reference plane's own opacity).
  opacity: 0.18,
  color: '#9fb7d9',
  // Outline only: no fill at all, just the faint edges/border.
  outlineOnly: false,
  edgeOpacity: 0.55,
});

const HEX = /^#[0-9a-f]{6}$/i;
const clamp01 = (value, fallback) => (
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : fallback
);

// Validate/normalize settings from storage or a patch merge.
// Anything malformed falls back to the default for that field.
export const normalizeGhostSettings = (raw) => {
  const d = DEFAULT_GHOST_SETTINGS;
  if (!raw || typeof raw !== 'object') return { ...d };
  return {
    opacity: clamp01(raw.opacity, d.opacity),
    color: typeof raw.color === 'string' && HEX.test(raw.color)
      ? raw.color.toLowerCase()
      : d.color,
    outlineOnly: typeof raw.outlineOnly === 'boolean'
      ? raw.outlineOnly
      : d.outlineOnly,
    edgeOpacity: clamp01(raw.edgeOpacity, d.edgeOpacity),
  };
};
