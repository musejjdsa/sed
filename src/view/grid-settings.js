// Pure grid presentation settings: defaults, normalization of
// untrusted persisted values, and WCAG contrast helpers used to
// keep the defaults legible against the pane backdrop. No
// Three/DOM here — grid.js consumes the normalized settings,
// view-toolbar.js edits them, layout.js persists them.
//
// Contrast audit (v1.20.0): the pane backdrop is a radial
// gradient #1e2531 (centre) -> #14181f (edge), identical in
// Rendered/Solids/Wireframe. The old major colour #59637a at
// 0.85 alpha blended to ~#505a6f on the centre backdrop — only
// ~2.2:1 contrast, hence "light gray on medium gray" at small
// cells. Defaults below: major #93a9c9 @ 0.95 (~5.9:1 centre,
// ~6.8:1 edge), minor #667b9c @ 0.55 (~2.0:1 — deliberately
// subordinate but visible), axes >= 5.5:1.

export const PANE_BACKGROUNDS = Object.freeze(['#1e2531', '#14181f']);

export const DEFAULT_GRID_SETTINGS = Object.freeze({
  majorEvery: 5,
  minorColor: '#667b9c',
  minorOpacity: 0.55,
  majorColor: '#93a9c9',
  majorOpacity: 0.95,
  showAxes: true,
  axisColors: Object.freeze(['#ff6b61', '#63d68f', '#6aa8ff']),
  axisOpacity: 1,
  // Spotlight disc presentation (Preferences > All Preferences >
  // Grid). Size multiplies the footprint-diagonal radius (1 =
  // diameter ~2x the selection footprint); feather is the radius
  // fraction where alpha starts fading to the rim; opacity
  // multiplies every spotlight line; colour override replaces the
  // minor/major colours inside the disc (axes keep theirs).
  spotlightSize: 1,
  spotlightFeather: 0.65,
  spotlightOpacity: 1,
  spotlightColorOverride: false,
  spotlightColor: '#ffb454',
});

const HEX = /^#[0-9a-f]{6}$/i;
const clamp01 = (value, fallback) => (
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : fallback
);
const clampRange = (value, min, max, fallback) => (
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
);
const color = (value, fallback) => (
  typeof value === 'string' && HEX.test(value)
    ? value.toLowerCase()
    : fallback
);

// Validate/normalize settings from storage or a patch merge.
// Anything malformed falls back to the default for that field.
export const normalizeGridSettings = (raw) => {
  const d = DEFAULT_GRID_SETTINGS;
  if (!raw || typeof raw !== 'object') {
    return { ...d, axisColors: [...d.axisColors] };
  }
  const majorEvery = Number.isInteger(raw.majorEvery)
    ? Math.min(50, Math.max(1, raw.majorEvery))
    : d.majorEvery;
  return {
    majorEvery,
    minorColor: color(raw.minorColor, d.minorColor),
    minorOpacity: clamp01(raw.minorOpacity, d.minorOpacity),
    majorColor: color(raw.majorColor, d.majorColor),
    majorOpacity: clamp01(raw.majorOpacity, d.majorOpacity),
    showAxes: typeof raw.showAxes === 'boolean' ? raw.showAxes : d.showAxes,
    axisColors: d.axisColors.map((fallback, i) => (
      color(Array.isArray(raw.axisColors) ? raw.axisColors[i] : null, fallback)
    )),
    axisOpacity: clamp01(raw.axisOpacity, d.axisOpacity),
    spotlightSize: clampRange(raw.spotlightSize, 0.5, 3, d.spotlightSize),
    spotlightFeather: clampRange(
      raw.spotlightFeather, 0, 0.95, d.spotlightFeather,
    ),
    spotlightOpacity: clamp01(raw.spotlightOpacity, d.spotlightOpacity),
    spotlightColorOverride: typeof raw.spotlightColorOverride === 'boolean'
      ? raw.spotlightColorOverride
      : d.spotlightColorOverride,
    spotlightColor: color(raw.spotlightColor, d.spotlightColor),
  };
};

const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// Hex colour alpha-blended over an opaque backdrop hex.
export const blendHex = (fg, alpha, bg) => {
  const f = rgbOf(fg);
  const b = rgbOf(bg);
  const a = clamp01(alpha, 1);
  return `#${f.map((v, i) => Math.round(v * a + b[i] * (1 - a))
    .toString(16).padStart(2, '0')).join('')}`;
};

const luminance = (hex) => {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// WCAG contrast ratio between two opaque hex colours (1..21).
export const contrastRatio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Contrast of a translucent line colour over a backdrop: blend
// first, then ratio against the backdrop itself.
export const effectiveContrast = (fg, alpha, bg) => (
  contrastRatio(blendHex(fg, alpha, bg), bg)
);
