// Pure command-palette model: flatten the menu model
// (menu-model.js) into searchable commands, rank fuzzy matches,
// and maintain the recent-command list persisted with the layout.
// No DOM here — command-palette.js renders this and
// modeler-app executes the chosen id through the same dispatch
// as the menu bar, so palette and menus can never diverge.

export const RECENT_COMMAND_LIMIT = 12;

// The same action reachable from two menus under different ids
// (Edit vs Model) is one palette command; recents recorded from
// either menu canonicalize to the first id.
const COMMAND_ALIASES = {
  'boolean-union': 'union',
  'model-cleanup': 'cleanup',
};

export const canonicalCommandId = (id) => COMMAND_ALIASES[id] ?? id;

// Requirement phrasing (not a claim about the current state), so
// a disabled row can say what it needs without guessing which
// condition failed. A menu item's own disabledReason wins.
const DISABLED_REASONS = {
  undo: 'Nothing to undo',
  redo: 'Nothing to redo',
  duplicate: 'Needs a selection',
  'duplicate-linked': 'Needs a selection',
  'make-single-user': 'Needs an instance in the selection',
  delete: 'Needs a selection',
  'lock-selection': 'Needs a selection',
  'unlock-all': 'Nothing is locked',
  'export-library-item': 'Needs one selected object or group',
  'add-library-variant': 'Needs one selected object or group',
  group: 'Needs at least two selected items',
  ungroup: 'Needs a selected group',
  'merge-weld': 'Needs mergeable objects in Object mode',
  union: 'Needs a unionable selection in Object mode',
  cleanup: 'Needs a cleanable selection in Object mode',
  'align-center': 'Needs 2+ items in an ortho view',
  'align-horizontal-min': 'Needs 2+ items in an ortho view',
  'align-horizontal-center': 'Needs 2+ items in an ortho view',
  'align-horizontal-max': 'Needs 2+ items in an ortho view',
  'align-vertical-min': 'Needs 2+ items in an ortho view',
  'align-vertical-center': 'Needs 2+ items in an ortho view',
  'align-vertical-max': 'Needs 2+ items in an ortho view',
  'distribute-horizontal': 'Needs 3+ items in an ortho view',
  'distribute-vertical': 'Needs 3+ items in an ortho view',
  cleave: 'Needs a selected face or object',
  inset: 'Needs a selected face',
  extrude: 'Needs a selected face',
  'split-face': 'Needs a selected face',
  'create-face': 'Needs 3+ selected vertices or edges',
  'join-faces': 'Needs 2+ selected faces in Face mode',
  'copy-texture': 'Needs a selected object or face',
  'paste-texture': 'Needs a copied texture and a selected object or face',
  'bake-mask': 'Needs a selected mask or masked target',
  'bake-intersection': 'Needs a selected Intersection volume or target',
  'apply-rotation': 'Needs a selection',
  'apply-position': 'Needs a selection',
  'apply-all': 'Needs a selection',
  'pivot-to-centroid': 'Needs a selection',
  'pivot-reset': 'Custom pivot is off',
  'set-origin-to-pivot': 'Needs the custom pivot and a selection',
  'flip-faces': 'Needs selected faces or objects',
  'recalculate-outside': 'Needs selected objects',
  'toggle-isolation': 'Needs a selection',
  're-isolate': 'Needs isolation and a selection',
  'theme-light': 'Not yet available',
};

// Leaf menu items only (submenu parents are paths, not
// commands), deduplicated by canonical id and by label — Align
// appears in both Edit and Model with the same ids, Boolean
// Union/Cleanup under two ids. An enabled duplicate replaces a
// disabled first occurrence so the row is never greyed out when
// some menu route would work.
export const flattenMenuCommands = (menus) => {
  const commands = [];
  const byKey = new Map();
  const walk = (items, path, parentDisabled) => {
    for (const entry of items ?? []) {
      if (!entry || entry.separator) continue;
      const disabled = parentDisabled || Boolean(entry.disabled);
      if (entry.submenu) {
        walk(entry.submenu, [...path, entry.label], disabled);
        continue;
      }
      const id = canonicalCommandId(entry.id);
      const command = {
        id,
        label: entry.label,
        path: path.join(' › '),
        shortcut: entry.shortcut ?? null,
        kind: entry.kind ?? null,
        checked: Boolean(entry.checked),
        disabled,
        disabledReason: disabled
          ? (entry.disabledReason ?? DISABLED_REASONS[id] ?? null)
          : null,
      };
      const keys = [`id:${id}`, `label:${entry.label.toLowerCase()}`];
      const existingIndex = keys
        .map((key) => byKey.get(key))
        .find((index) => index !== undefined);
      if (existingIndex === undefined) {
        keys.forEach((key) => byKey.set(key, commands.length));
        commands.push(command);
      } else if (commands[existingIndex].disabled && !disabled) {
        commands[existingIndex] = command;
      }
    }
  };
  for (const menu of menus ?? []) walk(menu.items, [menu.label], false);
  return commands;
};

const normalizeText = (value) => String(value ?? '')
  .toLowerCase()
  .replace(/[.…]/g, '')
  .trim();

// Subsequence match score, or null. Consecutive runs and word
// starts score higher; long gaps score lower.
const fuzzyScore = (query, text) => {
  let score = 0;
  let at = 0;
  let previous = -2;
  for (const char of query) {
    const found = text.indexOf(char, at);
    if (found < 0) return null;
    score += 10;
    if (found === previous + 1) score += 15;
    if (found === 0 || /[\s\-/›]/.test(text[found - 1])) score += 12;
    score -= Math.min(found - at, 10);
    previous = found;
    at = found + 1;
  }
  return score;
};

const tokenScore = (token, command) => {
  const label = normalizeText(command.label);
  const path = normalizeText(command.path);
  const shortcut = normalizeText(command.shortcut).replace(/\+/g, ' ');
  if (label === token) return 1000;
  if (label.startsWith(token)) return 850 - label.length;
  const wordAt = label.split(/\s+/).findIndex((word) => word.startsWith(token));
  if (wordAt >= 0) return 750 - wordAt * 10 - label.length;
  const inLabel = label.indexOf(token);
  if (inLabel >= 0) return 650 - inLabel * 5 - label.length;
  if (path.includes(token) || shortcut.includes(token)) return 450;
  const fuzzy = fuzzyScore(token, label);
  if (fuzzy !== null) return 250 + fuzzy;
  const fuzzyPath = fuzzyScore(token, `${path} ${label}`);
  return fuzzyPath === null ? null : 120 + fuzzyPath;
};

// Ranked results for `query`. Empty query: recent commands
// first (in recency order, flagged `recent`), then the rest in
// menu order. Otherwise every query token must match the label,
// path, or shortcut (substring or fuzzy subsequence); enabled
// commands get a small boost so an exact disabled match still
// shows but a near enabled one wins ties.
export const searchCommands = (commands, query, recentIds = []) => {
  const recents = normalizeRecentCommandIds(recentIds);
  const recentRank = new Map(recents.map((id, index) => [id, index]));
  const tokens = normalizeText(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    return [...commands]
      .map((command, index) => ({
        ...command,
        recent: recentRank.has(command.id),
        _order: recentRank.has(command.id)
          ? recentRank.get(command.id)
          : recents.length + index,
      }))
      .sort((a, b) => a._order - b._order)
      .map(({ _order, ...command }) => command);
  }
  return commands
    .map((command, index) => {
      const scores = tokens.map((token) => tokenScore(token, command));
      if (scores.some((score) => score === null)) return null;
      const score = scores.reduce((sum, value) => sum + value, 0)
        + (command.disabled ? 0 : 40)
        + (recentRank.has(command.id) ? 15 : 0);
      return { ...command, recent: recentRank.has(command.id), score, _order: index };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a._order - b._order)
    .map(({ _order, ...command }) => command);
};

// Recent ids from storage (untrusted): strings only, canonical,
// deduplicated, capped.
export const normalizeRecentCommandIds = (raw) => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const ids = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !value) continue;
    const id = canonicalCommandId(value);
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= RECENT_COMMAND_LIMIT) break;
  }
  return ids;
};

export const recordRecentCommand = (recentIds, id) => (
  id
    ? normalizeRecentCommandIds([canonicalCommandId(id), ...recentIds ?? []])
    : normalizeRecentCommandIds(recentIds)
);

// First enabled row (the Enter target on open / after typing),
// or 0 when everything is disabled, -1 when there are no rows.
export const defaultPaletteSelection = (results) => {
  if (!results.length) return -1;
  const enabled = results.findIndex((command) => !command.disabled);
  return enabled >= 0 ? enabled : 0;
};

// Arrow-key movement wraps through every row, disabled included
// (their reason stays readable); Enter on a disabled row is a
// no-op in the component.
export const movePaletteSelection = (index, delta, count) => {
  if (!count) return -1;
  return ((index + delta) % count + count) % count;
};
