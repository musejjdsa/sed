// Dark-theme contrast regression: token pairs used for text in the
// sidebar/menus must stay at WCAG AA (>= 4.5:1 for normal text),
// including opacity-dimmed states blended over their background.
// Guards the selected-outliner-row hover bug (dark accent ink left
// on the dark row-hover surface, 1.2:1).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(
  fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const css = read('../css/style.css');
const button = read('../src/components/controls/sed-button.js');
const select = read('../src/components/controls/sed-select.js');

const token = (name) => {
  const match = css.match(new RegExp(`--sed-${name}:\\s*(#[0-9a-f]{6})`, 'i'));
  assert.ok(match, `--sed-${name} token present`);
  return match[1];
};
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const luminance = (hex) => rgb(hex)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const blend = (fg, bg, alpha) => `#${rgb(fg)
  .map((c, i) => Math.round(255 * (c * alpha + rgb(bg)[i] * (1 - alpha)))
    .toString(16).padStart(2, '0')).join('')}`;

test('sidebar/menu text token pairs meet WCAG AA', () => {
  const t = Object.fromEntries(
    ['bg', 'panel', 'surface', 'surface-hover', 'text', 'muted',
      'accent', 'accent-hover', 'accent-ink', 'danger']
      .map((name) => [name, token(name)]));
  const pairs = [
    ['outliner hover', t.text, t['surface-hover']],
    ['outliner selected', t['accent-ink'], t.accent],
    ['outliner selected hover', t['accent-ink'], t['accent-hover']],
    ['menu hover', t.text, t['surface-hover']],
    ['menu shortcut hover', t.muted, t['surface-hover']],
    ['muted on panel (inspector/materials/diagnostics)', t.muted, t.panel],
    ['muted on bg', t.muted, t.bg],
    ['accent on surface (prefs current)', t.accent, t.surface],
    ['accent on hover (select selected)', t.accent, t['surface-hover']],
    ['danger on surface', t.danger, t.surface],
    // Opacity-dimmed states, blended over the hover background.
    ['ghost row hover', blend(t.text, t['surface-hover'], 0.82), t['surface-hover']],
    ['off row hover', blend(t.text, t['surface-hover'], 0.66), t['surface-hover']],
    ['kind label selected', blend(t['accent-ink'], t.accent, 0.82), t.accent],
    ['kind label selected hover',
      blend(t['accent-ink'], t['accent-hover'], 0.82), t['accent-hover']],
  ];
  for (const [name, fg, bg] of pairs) {
    assert.ok(ratio(fg, bg) >= 4.5,
      `${name}: ${fg} on ${bg} is ${ratio(fg, bg).toFixed(2)}:1 (< 4.5)`);
  }
});

test('pressed row hover keeps light bg with dark ink', () => {
  assert.match(button, /:host\(\[pressed\]\) \.face:hover/);
  assert.match(button, /--sed-accent-hover/);
  assert.match(button, /:host\(\[variant="row"\]\) \.face:hover/);
  assert.match(select, /\.option\.highlighted \{[^}]*--sed-surface-hover/);
});
