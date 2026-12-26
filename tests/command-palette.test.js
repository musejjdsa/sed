// Command palette (v1.48.0, UX queue item 1): pure model —
// menu flattening/dedupe, fuzzy ranking, recents, selection
// movement — plus layout persistence and source wiring for
// Ctrl+K / Cmd+K.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildMenus, menuStateFromStore } from '../src/components/menu-model.js';
import {
  canonicalCommandId, defaultPaletteSelection, flattenMenuCommands,
  movePaletteSelection, normalizeRecentCommandIds, recordRecentCommand,
  searchCommands, RECENT_COMMAND_LIMIT,
} from '../src/components/command-palette-model.js';
import { normalizeLayout } from '../src/view/layout.js';
import { Store } from '../src/app/store.js';

const commands = () => flattenMenuCommands(
  buildMenus(menuStateFromStore(new Store())),
);
const byId = (list, id) => list.find((command) => command.id === id);
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('flatten: leaf commands only, paths, deduped across menus', () => {
  const list = commands();
  const ids = list.map((command) => command.id);
  assert.equal(new Set(ids).size, ids.length);
  // Submenu parents are paths, not commands.
  for (const parent of ['align', 'apply-transforms', 'pivot', 'theme']) {
    assert.equal(byId(list, parent), undefined, parent);
  }
  // Align lives in Edit and Model with the same ids: one row,
  // first (Edit) path kept.
  assert.equal(ids.filter((id) => id === 'align-center').length, 1);
  assert.equal(byId(list, 'align-center').path, 'Edit › Align');
  // Boolean Union / Cleanup have per-menu ids: one row each.
  assert.equal(list.filter((c) => c.label === 'Boolean Union').length, 1);
  assert.equal(list.filter((c) => c.label === 'Cleanup').length, 1);
  assert.equal(byId(list, 'apply-all').path, 'Model › Apply Transforms');
  assert.equal(byId(list, 'export-glb').path, 'File');
  assert.equal(byId(list, 'command-palette').shortcut, 'Ctrl+K');
  assert.equal(canonicalCommandId('boolean-union'), 'union');
  assert.equal(canonicalCommandId('model-cleanup'), 'cleanup');
});

test('flatten: disabled state and reasons, checked toggles', () => {
  const list = commands(); // fresh store: no selection/history
  assert.equal(byId(list, 'undo').disabled, true);
  assert.equal(byId(list, 'undo').disabledReason, 'Nothing to undo');
  assert.equal(byId(list, 'duplicate').disabledReason, 'Needs a selection');
  assert.equal(byId(list, 'theme-light').disabled, true);
  assert.match(byId(list, 'theme-light').disabledReason, /Not yet available/);
  assert.equal(byId(list, 'add-box').disabled, false);
  assert.equal(byId(list, 'add-box').disabledReason, null);
  assert.equal(byId(list, 'theme-dark').checked, true);
  assert.equal(byId(list, 'toggle-grid').kind, 'checkbox');
});

test('search: substring, word prefix, fuzzy, path and shortcut', () => {
  const list = commands();
  assert.equal(searchCommands(list, 'union')[0].id, 'union');
  assert.equal(searchCommands(list, 'distribute v')[0].id, 'distribute-vertical');
  // Fuzzy subsequence: bxp -> Export GLB… / Add Box both match,
  // a label match outranks path-only matches.
  const fuzzy = searchCommands(list, 'glb');
  assert.equal(fuzzy[0].id, 'export-glb');
  assert.ok(searchCommands(list, 'bnun').some((c) => c.id === 'union'));
  // Menu path is searchable.
  assert.ok(searchCommands(list, 'preferences theme')
    .some((c) => c.id === 'theme-dark'));
  // Shortcut is searchable.
  assert.ok(searchCommands(list, 'ctrl z').some((c) => c.id === 'undo'));
  assert.deepEqual(searchCommands(list, 'zzzzqq'), []);
  // Exact disabled match still shows (greyed, with reason).
  const undo = searchCommands(list, 'undo')[0];
  assert.equal(undo.id, 'undo');
  assert.equal(undo.disabled, true);
});

test('search: empty query lists recents first, then menu order', () => {
  const list = commands();
  const results = searchCommands(list, '', ['union', 'add-box', 'bogus-id']);
  assert.deepEqual(results.slice(0, 2).map((c) => c.id), ['union', 'add-box']);
  assert.equal(results[0].recent, true);
  assert.equal(results[2].recent, false);
  assert.equal(results.length, list.length);
  // Whitespace-only query behaves as empty.
  assert.equal(searchCommands(list, '  ', ['union'])[0].id, 'union');
});

test('recents: record, canonicalize, dedupe, cap, normalize junk', () => {
  let recents = [];
  recents = recordRecentCommand(recents, 'add-box');
  recents = recordRecentCommand(recents, 'boolean-union');
  recents = recordRecentCommand(recents, 'add-box');
  assert.deepEqual(recents, ['add-box', 'union']);
  for (let i = 0; i < RECENT_COMMAND_LIMIT + 5; i += 1) {
    recents = recordRecentCommand(recents, `cmd-${i}`);
  }
  assert.equal(recents.length, RECENT_COMMAND_LIMIT);
  assert.equal(recents[0], `cmd-${RECENT_COMMAND_LIMIT + 4}`);
  assert.deepEqual(normalizeRecentCommandIds(null), []);
  assert.deepEqual(
    normalizeRecentCommandIds(['union', 42, '', 'boolean-union', 'add-box']),
    ['union', 'add-box'],
  );
  assert.deepEqual(recordRecentCommand(['union'], null), ['union']);
});

test('selection: default is first enabled; arrows wrap', () => {
  assert.equal(defaultPaletteSelection([]), -1);
  assert.equal(defaultPaletteSelection([
    { disabled: true }, { disabled: false }, { disabled: false },
  ]), 1);
  assert.equal(defaultPaletteSelection([{ disabled: true }]), 0);
  assert.equal(movePaletteSelection(0, -1, 3), 2);
  assert.equal(movePaletteSelection(2, 1, 3), 0);
  assert.equal(movePaletteSelection(1, 1, 3), 2);
  assert.equal(movePaletteSelection(0, 1, 0), -1);
});

test('layout: recentCommands persist, junk normalized', () => {
  const views = ['front', 'top', 'right', 'perspective'];
  assert.deepEqual(normalizeLayout(null, views).recentCommands, []);
  assert.deepEqual(
    normalizeLayout({ recentCommands: ['union', 'union', 7, 'add-box'] }, views)
      .recentCommands,
    ['union', 'add-box'],
  );
  assert.deepEqual(
    normalizeLayout({ recentCommands: 'union' }, views).recentCommands, [],
  );
});

test('wiring: Ctrl+K/Cmd+K toggle, palette dispatch, registration', () => {
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /event\.ctrlKey \|\| event\.metaKey/);
  assert.match(app, /event\.key\.toLowerCase\(\) === 'k'/);
  assert.match(app, /command-palette'\)\.toggle\(\)/);
  assert.match(app, /command-palette-action/);
  assert.match(app, /runMenuCommand\(detail\.id\)/);
  // File-picker commands route through the menu bar.
  assert.match(app, /sed-menu-bar'\)\?\.activate\(id\)/);
  const register = source('../src/components/register.js');
  assert.match(register, /'command-palette': CommandPalette/);
  const palette = source('../src/components/command-palette.js');
  assert.match(palette, /ArrowDown/);
  assert.match(palette, /ArrowUp/);
  assert.match(palette, /'Enter'/);
  assert.match(palette, /'Escape'/);
  assert.match(palette, /flattenMenuCommands/);
});
