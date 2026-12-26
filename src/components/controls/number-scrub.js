// Pure math for sed-input scrubbing: hover wheel, click-drag scrub
// and ArrowUp/ArrowDown stepping. Metre fields (unit="m") step 1m
// per arrow press, Shift = 10m (Sampson's spec); other number
// fields step by their step attribute, Shift = 10x. Wheel/drag use
// finer increments so a hover-scroll doesn't leap whole metres.

export const arrowStep = ({ metre = false, step = 1, shift = false } = {}) => (
  (metre ? 1 : step) * (shift ? 10 : 1)
);

// One wheel notch (accumulated |deltaY| >= threshold).
export const WHEEL_THRESHOLD_PX = 40;
export const wheelStep = ({ metre = false, step = 1, shift = false } = {}) => (
  (metre ? 0.1 : step) * (shift ? 10 : 1)
);

// Value change per horizontal drag pixel.
export const scrubPerPixel = ({ metre = false, step = 1, shift = false } = {}) => (
  (metre ? 0.01 : step / 4) * (shift ? 10 : 1)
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
