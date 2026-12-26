// Diagnostics log: a bounded, session-only record of major
// actions and their outcomes (success / refused / failed /
// cancelled), so "did that cleave actually work, and what did it
// snap to?" is answerable after the fact — by the user in the
// View > Diagnostics panel, and by us when they paste/export it.
// Pure helpers here; the Store owns the entries and settings,
// preferences-dialog edits the settings, diagnostics-panel.js
// renders the log. Settings persist with the layout; entries do
// not (a stale log from a previous session would mislead).

export const DEFAULT_DIAGNOSTIC_SETTINGS = Object.freeze({
  enabled: true, // on by default
  historySize: 100, // last N actions kept
});

export const MIN_DIAGNOSTIC_HISTORY = 10;
export const MAX_DIAGNOSTIC_HISTORY = 1000;

export const DIAGNOSTIC_OUTCOMES = Object.freeze([
  'success', 'refused', 'failed', 'cancelled', 'info',
]);

// Validate/normalize settings from storage or UI input. Anything
// malformed falls back per-field; history size clamps to range.
export const normalizeDiagnosticSettings = (raw) => {
  const settings = { ...DEFAULT_DIAGNOSTIC_SETTINGS };
  if (!raw || typeof raw !== 'object') return settings;
  if (typeof raw.enabled === 'boolean') settings.enabled = raw.enabled;
  const size = Number(raw.historySize);
  if (Number.isFinite(size)) {
    settings.historySize = Math.min(
      MAX_DIAGNOSTIC_HISTORY,
      Math.max(MIN_DIAGNOSTIC_HISTORY, Math.round(size)),
    );
  }
  return settings;
};

// Append one entry to the ring buffer (mutates and returns the
// array, trimmed to the newest `historySize`). Entry shape:
// { at: ISO timestamp, action, outcome, details } — details is a
// plain string (already formatted) so export/copy stay trivial
// and no scene references are retained.
export const appendDiagnostic = (entries, settings, entry) => {
  if (!settings.enabled) return entries;
  entries.push({
    at: entry.at ?? new Date().toISOString(),
    action: String(entry.action ?? 'action'),
    outcome: DIAGNOSTIC_OUTCOMES.includes(entry.outcome)
      ? entry.outcome : 'info',
    details: String(entry.details ?? ''),
  });
  const excess = entries.length - settings.historySize;
  if (excess > 0) entries.splice(0, excess);
  return entries;
};

// Trim an existing log after the history size shrinks.
export const trimDiagnostics = (entries, settings) => {
  const excess = entries.length - settings.historySize;
  if (excess > 0) entries.splice(0, excess);
  return entries;
};

const fmtNumber = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? String(Number(n.toFixed(6))) : '?';
};

export const formatDiagnosticVector = (vector) => (
  Array.isArray(vector)
    ? `(${vector.map(fmtNumber).join(', ')})`
    : '(?)'
);

// One object-cleave endpoint as the controller resolved it:
// { world, snap: { kind, label, nodeId, index, edge, axis,
// value } }. Names the snap kind and the vertex/edge it took,
// which is exactly what was invisible when a cleave misbehaved.
export const describeCleaveEndpoint = (endpoint) => {
  if (!endpoint?.world) return 'unknown endpoint';
  const snap = endpoint.snap ?? { kind: 'free' };
  const where = formatDiagnosticVector(endpoint.world);
  switch (snap.kind) {
    case 'vertex':
      return `vertex snap: ${snap.label ?? `vertex ${snap.index}`} at ${where}`;
    case 'midpoint':
      return `midpoint snap: ${snap.label
        ?? `midpoint of edge ${snap.edge?.join('–')}`} at ${where}`;
    case 'intersection':
      return `edge intersection snap at ${where}`;
    case 'alignment':
      return `alignment snap: ${'XYZ'[snap.axis] ?? '?'} = `
        + `${fmtNumber(snap.value)} (${snap.label ?? 'vertex'}) at ${where}`;
    case 'grid':
      return `grid snap at ${where}`;
    default:
      return `free point at ${where}`;
  }
};

// Cutting plane { normal, w } in readable form.
export const describeCleavePlane = (plane) => (plane?.normal
  ? `plane normal ${formatDiagnosticVector(plane.normal)}, `
    + `w = ${fmtNumber(plane.w)}`
  : 'no plane');

// One entry as a single text line (panel, copy and export all
// share this so what the user sees is what they paste to us).
export const formatDiagnosticEntry = (entry) => {
  const time = new Date(entry.at);
  const stamp = Number.isNaN(time.getTime())
    ? String(entry.at)
    : time.toLocaleTimeString([], { hour12: false });
  const details = entry.details ? ` — ${entry.details}` : '';
  return `[${stamp}] ${entry.action}: ${entry.outcome}${details}`;
};

// Whole log as text, oldest first (chronological reading order
// for a pasted report; the panel shows newest first).
export const formatDiagnosticsText = (entries) => (
  entries.map(formatDiagnosticEntry).join('\n')
);
