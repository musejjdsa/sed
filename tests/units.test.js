// Imperial/Metric unit-system facade (v1.60.0): scene values are
// always metres; the system only changes display and how a plain
// number in a length field is read (metres vs feet). Explicit
// suffixes parse identically in both systems.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  formatArea, formatImperialLength, formatLength, formatLengthVector,
  formatSpeed, formatVolume, normalizeUnitSystem,
  parseLengthToMetres, unitSystemShortLabel,
} from '../src/model/units.js';
import { Store } from '../src/app/store.js';
import { normalizeLayout } from '../src/view/layout.js';
import { walkScaleLabel } from '../src/model/walkthrough.js';
import {
  arrowStep, scrubPerPixel, wheelStep,
} from '../src/components/controls/number-scrub.js';
import {
  buildToolOptions, toolOptionsStateFromStore,
} from '../src/components/tool-options-model.js';

const close = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;
const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const FT = 0.3048;
const IN = 0.0254;

test('unit system: normalize defaults to metric', () => {
  assert.equal(normalizeUnitSystem('imperial'), 'imperial');
  assert.equal(normalizeUnitSystem('metric'), 'metric');
  for (const junk of [null, undefined, 'feet', 42, {}]) {
    assert.equal(normalizeUnitSystem(junk), 'metric');
  }
  assert.equal(unitSystemShortLabel('imperial'), 'ft/in');
  assert.equal(unitSystemShortLabel('metric'), 'm');
});

test('plain numbers: metres in Metric, feet in Imperial', () => {
  assert.ok(close(parseLengthToMetres('2.5', 'metric'), 2.5));
  assert.ok(close(parseLengthToMetres('2.5'), 2.5)); // default metric
  assert.ok(close(parseLengthToMetres('2.5', 'imperial'), 2.5 * FT));
  assert.ok(close(parseLengthToMetres('-2', 'imperial'), -2 * FT));
  assert.ok(close(parseLengthToMetres('1/2', 'imperial'), 0.5 * FT));
  assert.ok(close(parseLengthToMetres('9 1/2', 'imperial'), 9.5 * FT));
  // Programmatic numbers are always internal metres.
  assert.ok(close(parseLengthToMetres(2.5, 'imperial'), 2.5));
});

test('explicit suffixes win in both systems', () => {
  for (const system of ['metric', 'imperial']) {
    assert.ok(close(parseLengthToMetres('2.5m', system), 2.5));
    assert.ok(close(parseLengthToMetres('250cm', system), 2.5));
    assert.ok(close(parseLengthToMetres('23.75ft', system), 23.75 * FT));
    assert.ok(close(parseLengthToMetres('6in', system), 6 * IN));
    assert.ok(close(parseLengthToMetres(`5' 9 1/2"`, system),
      5 * FT + 9.5 * IN));
    assert.ok(close(parseLengthToMetres('5ft 9in', system),
      5 * FT + 9 * IN));
  }
});

test('imperial formatting: feet/inches with reduced fractions', () => {
  assert.equal(formatImperialLength(0), '0"');
  assert.equal(formatImperialLength(FT), `1'`);
  assert.equal(formatImperialLength(5 * FT + 9.5 * IN), `5' 9 1/2"`);
  assert.equal(formatImperialLength(9.5 * IN), `9 1/2"`);
  assert.equal(formatImperialLength(0.5 * IN), `1/2"`);
  assert.equal(formatImperialLength(6 * IN), `6"`);
  assert.equal(formatImperialLength(-(5 * FT + 9.5 * IN)), `-5' 9 1/2"`);
  assert.equal(formatImperialLength(1.7), `5' 6 15/16"`);
  assert.equal(formatImperialLength(0.17), `6 11/16"`);
  assert.equal(formatImperialLength(Number.NaN), '');
  // Rounding carries across the foot boundary.
  assert.equal(formatImperialLength(11.999 * IN), `1'`);
  assert.equal(formatImperialLength(23.999 * IN), `2'`);
});

test('formatLength round-trips within 1/64 inch', () => {
  for (const metres of [0, 0.001, 0.0254, 0.17, 0.5, 1, 1.7, 2,
    3.25, 10, 100, -1.234]) {
    const text = formatLength(metres, 'imperial');
    const back = parseLengthToMetres(text, 'imperial');
    assert.ok(Math.abs(back - metres) <= IN / 64 + 1e-12,
      `${metres} -> ${text} -> ${back}`);
  }
  // Exact ft/in values round-trip exactly.
  assert.ok(close(
    parseLengthToMetres(formatLength(5 * FT + 9.5 * IN, 'imperial'),
      'imperial'),
    5 * FT + 9.5 * IN,
  ));
  // Metric display is unchanged.
  assert.equal(formatLength(2.5, 'metric'), '2.5');
  assert.equal(formatLength(2.5, 'metric', { withUnit: true }), '2.5 m');
  assert.equal(formatLength(2.5, 'imperial', { withUnit: true }),
    formatImperialLength(2.5));
  assert.equal(formatLength(1, 'metric', { signed: true }), '+1');
  assert.equal(formatLength(-1, 'imperial', { signed: true }),
    `-3' 3 3/8"`);
});

test('vectors, volume and speed follow the system', () => {
  assert.equal(formatLengthVector([1, 2, 3], 'metric'), '(1.00, 2.00, 3.00)');
  assert.equal(formatLengthVector([FT, 6 * IN, 0], 'imperial'),
    `(1', 6", 0")`);
  assert.equal(formatVolume(2, 'metric'), '2 m³');
  assert.equal(formatVolume(FT ** 3, 'imperial'), '1 ft³');
  assert.equal(formatArea(2.5, 'metric'), '2.5 m²');
  assert.equal(formatArea(FT ** 2, 'imperial'), '1 ft²');
  assert.equal(formatArea(1, 'imperial'), '10.764 ft²');
  assert.equal(formatArea(0.0004, 'metric'), '0.0004 m²');
  assert.equal(formatSpeed(4.2, 'metric'), '4.2m/s');
  assert.equal(formatSpeed(FT, 'imperial'), '1 ft/s');
});

test('scrub increments: 1m/0.1m metric, 1ft/1in imperial', () => {
  assert.equal(arrowStep({ metre: true }), 1);
  assert.equal(arrowStep({ metre: true, shift: true }), 10);
  assert.ok(close(arrowStep({ metre: true, unitSystem: 'imperial' }), FT));
  assert.ok(close(
    arrowStep({ metre: true, shift: true, unitSystem: 'imperial' }),
    10 * FT,
  ));
  assert.equal(wheelStep({ metre: true }), 0.1);
  assert.ok(close(wheelStep({ metre: true, unitSystem: 'imperial' }), IN));
  assert.equal(scrubPerPixel({ metre: true }), 0.01);
  assert.ok(close(
    scrubPerPixel({ metre: true, unitSystem: 'imperial' }), IN / 16,
  ));
  // Non-length fields are untouched by the system.
  assert.equal(arrowStep({ step: 5, unitSystem: 'imperial' }), 5);
});

test('store: switching units changes readouts, never the scene', () => {
  const store = new Store();
  const before = store.exportScene();
  assert.equal(store.unitSystem, 'metric');
  const kinds = [];
  store.addEventListener('change', ({ detail }) => kinds.push(detail.kind));
  store.setUnitSystem('imperial');
  assert.equal(store.unitSystem, 'imperial');
  assert.ok(kinds.includes('units'));
  assert.match(store.status, /Units: Imperial/);
  assert.equal(store.exportScene(), before);
  // Dimension edit: plain number is feet now.
  const box = Object.values(store.scene.nodes)
    .find((n) => n.name === 'Box A');
  store.selectNodes([box.id]);
  assert.ok(store.setSelectionDimensionAxis(0, '10'));
  assert.ok(close(store.selectionDimensionsWorld().size[0], 10 * FT));
  assert.match(store.status, /Width set to 10'/);
  // Explicit metric suffix still works in Imperial.
  assert.ok(store.setSelectionDimensionAxis(0, '2m'));
  assert.ok(close(store.selectionDimensionsWorld().size[0], 2));
  store.setUnitSystem('metric');
  assert.ok(store.setSelectionDimensionAxis(0, '3'));
  assert.ok(close(store.selectionDimensionsWorld().size[0], 3));
  // Junk falls back to metric; same-system set is a no-op.
  store.setUnitSystem('imperial');
  store.setUnitSystem('bogus');
  assert.equal(store.unitSystem, 'metric');
});

test('layout persists unitSystem, junk defaults to metric', () => {
  const views = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
  assert.equal(normalizeLayout({ unitSystem: 'imperial' }, views).unitSystem,
    'imperial');
  assert.equal(normalizeLayout({}, views).unitSystem, 'metric');
  assert.equal(normalizeLayout({ unitSystem: 'feet' }, views).unitSystem,
    'metric');
});

test('walkthrough height/eye label follows the system', () => {
  assert.equal(walkScaleLabel(1),
    'Player 1x · height 1.8m (eye 1.7m)');
  assert.equal(walkScaleLabel(0.1),
    'Player 1/10 · height 0.18m (eye 0.17m)');
  assert.equal(walkScaleLabel(1, 'imperial'),
    `Player 1x · height 5' 10 7/8" (eye 5' 6 15/16")`);
  assert.equal(walkScaleLabel(0.1, 'imperial'),
    `Player 1/10 · height 7 3/32" (eye 6 11/16")`);
});

test('tool options lengths carry the system, values stay metres', () => {
  const store = new Store();
  store.setMode('face');
  store.setUnitSystem('imperial');
  const options = buildToolOptions(toolOptionsStateFromStore(store));
  const extrude = options.items.find((i) => i.id === 'extrude-distance');
  assert.equal(extrude.value, store.extrudeDistance);
  assert.equal(extrude.unit, 'ft/in');
  assert.equal(extrude.unitSystem, 'imperial');
  assert.match(extrude.title, /\(ft\/in\)/);
  const cell = options.grid.find((i) => i.id === 'grid-cell');
  assert.equal(cell.value, store.grid.cell);
  assert.equal(cell.unit, 'ft/in');
});

test('wiring: preferences control, persistence, field systems', () => {
  const dialog = source('../src/components/preferences-dialog.js');
  assert.match(dialog, /data-unit-system/);
  assert.match(dialog, /setUnitSystem/);
  assert.match(dialog, /Units/);
  const app = source('../src/components/modeler-app.js');
  assert.match(app, /this\.store\.unitSystem = this\.layout\.unitSystem/);
  assert.match(app, /this\.layout\.unitSystem = this\.store\.unitSystem/);
  const inspector = source('../src/components/inspector-panel.js');
  assert.match(inspector, /unit-system="\$\{unitSystem\}"/);
  assert.match(inspector, /'units'/);
  const input = source('../src/components/controls/sed-input.js');
  assert.match(input, /unit-system/);
  assert.match(input, /parseLengthToMetres\(this\.value, this\.unitSystem\)/);
  const gridForm = source('../src/components/grid-settings-form.js');
  assert.match(gridForm, /unit-system/);
  assert.match(gridForm, /parseLengthToMetres\(event\.target\.value, store\.unitSystem\)/);
});
