// Pure math for sed-input scrubbing: hover wheel, click-drag scrub
// and ArrowUp/ArrowDown stepping. Length fields (unit="m") step
// one base unit per arrow press — 1m in Metric, 1ft in Imperial —
// Shift = 10x (Sampson's spec); other number fields step by their
// step attribute, Shift = 10x. Wheel/drag use finer increments
// (0.1m / 1in per notch, 0.01m / 1/16in per drag pixel) so a
// hover-scroll doesn't leap whole base units. All values here are
// internal metres; the unit system only picks the increment.

import { normalizeUnitSystem } from '../../model/units.js';

const FT = 0.3048;
const IN = 0.0254;

const lengthBase = (unitSystem) => (
  normalizeUnitSystem(unitSystem) === 'imperial'
    ? { arrow: FT, wheel: IN, scrub: IN / 16 }
    : { arrow: 1, wheel: 0.1, scrub: 0.01 }
);

export const arrowStep = ({
  metre = false, step = 1, shift = false, unitSystem = 'metric',
} = {}) => (
  (metre ? lengthBase(unitSystem).arrow : step) * (shift ? 10 : 1)
);

// One wheel notch (accumulated |deltaY| >= threshold).
export const WHEEL_THRESHOLD_PX = 40;
export const wheelStep = ({
  metre = false, step = 1, shift = false, unitSystem = 'metric',
} = {}) => (
  (metre ? lengthBase(unitSystem).wheel : step) * (shift ? 10 : 1)
);

// Value change per horizontal drag pixel.
export const scrubPerPixel = ({
  metre = false, step = 1, shift = false, unitSystem = 'metric',
} = {}) => (
  (metre ? lengthBase(unitSystem).scrub : step / 4) * (shift ? 10 : 1)
);

export const scrubValue = (start, dxPx, options = {}) => (
  start + dxPx * scrubPerPixel(options)
);

// Accumulate wheel deltaY into whole notches; returns
// { notches, remainder } (notches signed: wheel up = positive).
export const wheelNotches = (accumulated, deltaY) => {
  const total = accumulated + deltaY;
  const notches = Math.trunc(total / WHEEL_THRESHOLD_PX);
  return {
    notches: -notches,
    remainder: total - notches * WHEEL_THRESHOLD_PX,
  };
};

export const clampToRange = (value, min, max) => {
  let next = value;
  if (min !== null && min !== undefined) next = Math.max(min, next);
  if (max !== null && max !== undefined) next = Math.min(max, next);
  return next;
};
