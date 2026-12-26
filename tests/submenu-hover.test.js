// Submenu hover intent (v1.34.1): crossing a sibling item
// diagonally toward a submenu (Visibility -> Ghost, Apply
// Transforms -> ...) must not close it before the pointer
// arrives. The pending-close timer is pure and tested with
// fake timers; DOM wiring/CSS are source-asserted (no DOM
// test harness in this project).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  SUBMENU_CLOSE_DELAY_MS, SubmenuHoverIntent,
} from '../src/components/submenu-hover.js';

const fakeTimers = () => {
  let nextId = 1;
  const pending = new Map();
  return {
    setTimeout: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { fn, ms });
      return id;
    },
    clearTimeout: (id) => pending.delete(id),
    fireAll: () => {
      const due = [...pending.values()];
      pending.clear();
      due.forEach(({ fn }) => fn());
    },
    delays: () => [...pending.values()].map(({ ms }) => ms),
  };
};

test('sibling hover defers the close by the intent delay', () => {
  const timers = fakeTimers();
  const intent = new SubmenuHoverIntent(SUBMENU_CLOSE_DELAY_MS, timers);
  let closed = 0;
  intent.schedule(() => { closed += 1; });
  assert.equal(intent.pending, true);
  assert.deepEqual(timers.delays(), [SUBMENU_CLOSE_DELAY_MS]);
  assert.equal(closed, 0); // not closed yet — pointer may be crossing
  timers.fireAll(); // pointer stayed on the sibling
  assert.equal(closed, 1);
  assert.equal(intent.pending, false);
});

test('entering the submenu cancels the pending close', () => {
  const timers = fakeTimers();
  const intent = new SubmenuHoverIntent(SUBMENU_CLOSE_DELAY_MS, timers);
  let closed = 0;
  intent.schedule(() => { closed += 1; }); // crossed Move Up
  intent.cancel(); // reached Ghost / the bridge
  timers.fireAll();
  assert.equal(closed, 0);
  assert.equal(intent.pending, false);
});

test('rescheduling replaces the pending close', () => {
  const timers = fakeTimers();
  const intent = new SubmenuHoverIntent(SUBMENU_CLOSE_DELAY_MS, timers);
  const closed = [];
  intent.schedule(() => closed.push('first'));
  intent.schedule(() => closed.push('second'));
  timers.fireAll();
  assert.deepEqual(closed, ['second']);
});

test('both menus share the hover wiring; submenu is flush with a bridge', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const outliner = read('../src/components/scene-outliner.js');
  const menuBar = read('../src/components/menu-bar.js');
  const hover = read('../src/components/submenu-hover.js');
  const css = read('../css/style.css');
  assert.match(outliner, /attachSubmenuHover\(panel\)/);
  assert.match(menuBar, /attachSubmenuHover\(this\)/);
  // No instant close on sibling mouseenter remains in either.
  assert.doesNotMatch(outliner, /sub\.hidden = true/);
  assert.doesNotMatch(menuBar, /panel\.hidden = true; \}\);/);
  // Entering the submenu cancels; keyboard focus is protected.
  assert.match(hover, /subpanel\.addEventListener\('mouseenter'/);
  assert.match(hover, /focusInside/);
  // Flush/overlap instead of the old 2px gap, both directions,
  // plus the invisible pointer bridge.
  assert.match(css, /left: calc\(100% - 1px\)/);
  assert.match(css, /right: calc\(100% - 1px\)/);
  assert.match(css, /&::before \{[^}]*left: -12px/);
  assert.doesNotMatch(css, /calc\(100% \+ 2px\)/);
});
