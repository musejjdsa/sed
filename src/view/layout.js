// Pure 4-pane layout math: which view each pane shows, where the
// separators sit, and how dragging / double-click reset moves them.
// No DOM here — modeler-app applies the fractions to the page and
// persists them; this module is unit-tested in tests/layout.test.js.
//
// Pane order is fixed: 0, 1, 2 are the stacked left column (top to
// bottom), 3 is the large right pane. Separators: one vertical between
// the left column and the large pane, two horizontal between the stacked
// panes. Sizes are fractions of the space available to the panes
// (separator thickness excluded), so they survive window resizes.
// Each pane's rendering mode (rendered/solids/wireframe, see
// render-modes.js) persists alongside the layout.

import { DEFAULT_RENDER_MODES, normalizeRenderModes } from './render-modes.js';
import { normalizeGridSettings } from './grid-settings.js';
import { normalizeGhostSettings } from './ghost-settings.js';
import { normalizeDiagnosticSettings } from '../app/diagnostics.js';
import { normalizePivot } from '../model/pivot.js';
import {
  DEFAULT_WALK_SCALE, normalizeWalkScale,
} from '../model/walkthrough.js';
import {
  DEFAULT_UNIT_SYSTEM, normalizeUnitSystem,
} from '../model/units.js';
import {
  normalizeCollapsedGroupIds, normalizeCollapsedInstanceIds,
} from './outliner-state.js';
import {
  normalizeRecentCommandIds,
} from '../components/command-palette-model.js';
import {
  DEFAULT_COLLAPSED_INSPECTOR_SECTIONS,
  normalizeCollapsedInspectorSections,
} from '../components/inspector-sections-model.js';

export const PANE_COUNT = 4;
export const LARGE_PANE = 3;

// Walkthrough always opens in the large (main) pane, whatever
// pane was active or showing Perspective before; the stacked
// panes stay visible beside it with the player box drawn in
// them. Clamped so a hypothetical smaller pane set still
// resolves to a real pane.
export const walkthroughPaneId = (paneCount = PANE_COUNT) => (
  Math.min(LARGE_PANE, Math.max(0, paneCount - 1))
);
export const SEPARATOR_PX = 6;
// A pane may not be dragged smaller than this (px) — unless the whole
// layout area is too small to honour it, in which case the minimum
// shrinks proportionally so every pane stays visible.
export const MIN_PANE_WIDTH_PX = 180;
export const MIN_PANE_HEIGHT_PX = 120;

export const DEFAULT_LAYOUT = Object.freeze({
  views: Object.freeze(['front', 'top', 'right', 'perspective']),
  activePane: LARGE_PANE,
  columnFraction: 0.5, // left column share of the width
  rowFractions: Object.freeze([1 / 3, 1 / 3, 1 / 3]), // left column heights
  renderModes: DEFAULT_RENDER_MODES, // per pane: solids x3 + rendered
  showNormals: false, // face-normal arrows (View menu toggle)
  // Perspective pane camera(s) drawn in ortho panes: position
  // marker + frustum cone + label (View menu / All Preferences
  // > General toggle). Off by default.
  showPerspectiveCamera: false,
  // Per-pane grid visibility (pane-header toggle): ortho panes
  // draw their view-plane grid, Perspective panes the XZ floor
  // grid. All on by default, Perspective included.
  gridVisible: Object.freeze([true, true, true, true]),
  // Preferences > Spotlight Grid: Perspective floor grid only
  // around the selection. Off by default (full floor grid).
  spotlightGrid: false,
  // Grid presentation settings (grid-settings.js).
  gridSettings: Object.freeze(normalizeGridSettings(null)),
  // Ghost-visibility presentation (All Preferences > Appearance).
  ghostSettings: Object.freeze(normalizeGhostSettings(null)),
  // Diagnostics log settings (app/diagnostics.js): enabled +
  // history size. Entries themselves are session-only.
  diagnosticSettings: Object.freeze(normalizeDiagnosticSettings(null)),
  // Custom transform pivot (model/pivot.js): editor state, so it
  // persists with the layout — never in scene JSON/autosave.
  pivot: Object.freeze(normalizePivot(null)),
  // Outliner groups collapsed in the Scene list, by node id
  // (view/outliner-state.js): editor state, persists with the
  // layout — never in scene JSON/autosave.
  collapsedOutlinerGroups: Object.freeze([]),
  // Nest instances beneath their earliest-created display parent
  // in the Scene list (display only; actual hierarchy untouched).
  // On by default, including layouts saved before it existed.
  nestInstancesInOutliner: true,
  // Auto-expand library subtrees in the Scene list. Off by
  // default, including layouts saved before it existed.
  autoExpandLibrarySubtrees: false,
  // Instance parents collapsed in the Scene list, by node id.
  collapsedOutlinerInstances: Object.freeze([]),
  // Command-palette recents (command ids, most recent first):
  // editor state, persists with the layout — never scene JSON.
  recentCommands: Object.freeze([]),
  // Inspector sections collapsed by id
  // (components/inspector-sections-model.js): editor state,
  // persists with the layout — never scene JSON/autosave.
  collapsedInspectorSections: DEFAULT_COLLAPSED_INSPECTOR_SECTIONS,
  // Walkthrough player scale (All Preferences > Walkthrough):
  // editor state, persists with the layout — never scene JSON.
  walkScale: DEFAULT_WALK_SCALE,
  // Length display/input system (All Preferences > General >
  // Units): 'metric' | 'imperial'. Display facade only — the
  // scene is always metres; editor state, persists with the
  // layout, never in scene JSON/autosave.
  unitSystem: DEFAULT_UNIT_SYSTEM,
});

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

// Smallest fraction one pane may take of `totalPx`, never more than an
// equal share (so tiny windows still fit every pane).
export const minFraction = (totalPx, minPx, paneCount) => {
  if (!(totalPx > 0)) return 1 / paneCount;
  return Math.min(minPx / totalPx, 1 / paneCount);
};

// Clamp the left-column fraction so neither side collapses.
export const clampColumnFraction = (fraction, totalWidthPx) => {
  const min = minFraction(totalWidthPx, MIN_PANE_WIDTH_PX, 2);
  return clamp(fraction, min, 1 - min);
};

// Column fraction for a pointer at `offsetPx` from the layout's left
// edge (the separator centre follows the pointer).
export const columnFractionAt = (offsetPx, totalWidthPx) => {
  if (!(totalWidthPx > 0)) return DEFAULT_LAYOUT.columnFraction;
  return clampColumnFraction(offsetPx / totalWidthPx, totalWidthPx);
};

// Move horizontal separator `index` (0 = between rows 0/1, 1 = between
// rows 1/2) by `deltaFraction` of the column height. Only the two rows
// it divides change; their combined share is preserved and neither may
// drop below the minimum.
export const resizeRows = (rowFractions, index, deltaFraction, totalHeightPx) => {
  const rows = [...rowFractions];
  const min = minFraction(totalHeightPx, MIN_PANE_HEIGHT_PX, 3);
  const combined = rows[index] + rows[index + 1];
  const upper = clamp(rows[index] + deltaFraction, min, combined - min);
  rows[index] = upper;
  rows[index + 1] = combined - upper;
  return rows;
};

// Double-click reset for a horizontal separator: equalize the two rows
// it divides, leaving the third row (and their combined share) alone.
// Predictable and local — resetting one separator never moves the other.
export const resetRowPair = (rowFractions, index) => {
  const rows = [...rowFractions];
  const half = (rows[index] + rows[index + 1]) / 2;
  rows[index] = half;
  rows[index + 1] = half;
  return rows;
};

// Row fractions adjusted so no row is below the minimum height for the
// current column height (e.g. a layout saved on a tall screen shown on a
// short one). Rows already above the minimum keep their proportions;
// only the deficit is taken from the taller rows. Stored fractions are
// untouched — this is for display, so growing the window restores them.
export const clampRowFractions = (rowFractions, totalHeightPx) => {
  const min = minFraction(totalHeightPx, MIN_PANE_HEIGHT_PX, 3);
  if (rowFractions.every((f) => f >= min)) return [...rowFractions];
  const rows = [...rowFractions];
  for (let pass = 0; pass < 3; pass += 1) {
    const fixed = rows.map((f) => f <= min);
    const fixedShare = fixed.filter(Boolean).length * min;
    const freeShare = rows.reduce((sum, f, i) => (fixed[i] ? sum : sum + f), 0);
    if (!freeShare) break;
    rows.forEach((f, i) => {
      rows[i] = fixed[i] ? min : (f / freeShare) * (1 - fixedShare);
    });
    if (rows.every((f) => f >= min - 1e-12)) break;
  }
  return rows;
};

export const resetColumnFraction = () => DEFAULT_LAYOUT.columnFraction;

// Validate/normalize a layout from storage (or anywhere untrusted).
// Anything missing or malformed falls back to the default for that part;
// row fractions are renormalized to sum to 1.
export const normalizeLayout = (raw, validViews) => {
  const fallback = {
    views: [...DEFAULT_LAYOUT.views],
    activePane: DEFAULT_LAYOUT.activePane,
    columnFraction: DEFAULT_LAYOUT.columnFraction,
    rowFractions: [...DEFAULT_LAYOUT.rowFractions],
    renderModes: [...DEFAULT_LAYOUT.renderModes],
    showNormals: DEFAULT_LAYOUT.showNormals,
    showPerspectiveCamera: DEFAULT_LAYOUT.showPerspectiveCamera,
    gridVisible: [...DEFAULT_LAYOUT.gridVisible],
    spotlightGrid: DEFAULT_LAYOUT.spotlightGrid,
    gridSettings: normalizeGridSettings(null),
    ghostSettings: normalizeGhostSettings(null),
    diagnosticSettings: normalizeDiagnosticSettings(null),
    pivot: normalizePivot(null),
    collapsedOutlinerGroups: [],
    nestInstancesInOutliner: DEFAULT_LAYOUT.nestInstancesInOutliner,
    autoExpandLibrarySubtrees: DEFAULT_LAYOUT.autoExpandLibrarySubtrees,
    collapsedOutlinerInstances: [],
    recentCommands: [],
    collapsedInspectorSections: [...DEFAULT_COLLAPSED_INSPECTOR_SECTIONS],
    walkScale: DEFAULT_WALK_SCALE,
    unitSystem: DEFAULT_UNIT_SYSTEM,
  };
  if (!raw || typeof raw !== 'object') return fallback;

  if (Array.isArray(raw.views)) {
    fallback.views = fallback.views.map((view, i) => (
      validViews.includes(raw.views[i]) ? raw.views[i] : view
    ));
  }
  if (Number.isInteger(raw.activePane)
    && raw.activePane >= 0 && raw.activePane < PANE_COUNT) {
    fallback.activePane = raw.activePane;
  }
  if (isFiniteNumber(raw.columnFraction)) {
    fallback.columnFraction = clamp(raw.columnFraction, 0.05, 0.95);
  }
  if (Array.isArray(raw.rowFractions) && raw.rowFractions.length === 3
    && raw.rowFractions.every((f) => isFiniteNumber(f) && f > 0)) {
    const sum = raw.rowFractions.reduce((total, f) => total + f, 0);
    fallback.rowFractions = raw.rowFractions.map((f) => f / sum);
  }
  // Layouts saved before render modes existed have no renderModes:
  // normalizeRenderModes fills in the per-pane defaults.
  fallback.renderModes = normalizeRenderModes(raw.renderModes);
  if (typeof raw.showNormals === 'boolean') {
    fallback.showNormals = raw.showNormals;
  }
  if (typeof raw.showPerspectiveCamera === 'boolean') {
    fallback.showPerspectiveCamera = raw.showPerspectiveCamera;
  }
  // Layouts saved before per-pane grids / spotlight existed have
  // neither field: grids default on, spotlight off.
  if (Array.isArray(raw.gridVisible)) {
    fallback.gridVisible = fallback.gridVisible.map((visible, i) => (
      typeof raw.gridVisible[i] === 'boolean' ? raw.gridVisible[i] : visible
    ));
  }
  if (typeof raw.spotlightGrid === 'boolean') {
    fallback.spotlightGrid = raw.spotlightGrid;
  }
  fallback.gridSettings = normalizeGridSettings(raw.gridSettings);
  fallback.ghostSettings = normalizeGhostSettings(raw.ghostSettings);
  fallback.diagnosticSettings = normalizeDiagnosticSettings(
    raw.diagnosticSettings,
  );
  fallback.pivot = normalizePivot(raw.pivot);
  fallback.collapsedOutlinerGroups = normalizeCollapsedGroupIds(
    raw.collapsedOutlinerGroups,
  );
  if (typeof raw.nestInstancesInOutliner === 'boolean') {
    fallback.nestInstancesInOutliner = raw.nestInstancesInOutliner;
  }
  if (typeof raw.autoExpandLibrarySubtrees === 'boolean') {
    fallback.autoExpandLibrarySubtrees = raw.autoExpandLibrarySubtrees;
  }
  fallback.collapsedOutlinerInstances = normalizeCollapsedInstanceIds(
    raw.collapsedOutlinerInstances,
  );
  fallback.recentCommands = normalizeRecentCommandIds(raw.recentCommands);
  fallback.collapsedInspectorSections =
    normalizeCollapsedInspectorSections(raw.collapsedInspectorSections);
  fallback.walkScale = normalizeWalkScale(raw.walkScale);
  fallback.unitSystem = normalizeUnitSystem(raw.unitSystem);
  return fallback;
};
