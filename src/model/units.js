// Unit-system facade for length input/display. Scene units are
// always metres internally (scene JSON, autosave and exports never
// change); the selected system only decides how lengths are shown
// and how a plain, unitless number in a length field is read:
//
//   Metric   plain 2.5  = 2.5 m     display 2.5
//   Imperial plain 2.5  = 2.5 ft    display 5' 9 1/2"
//
// An explicit suffix always wins in either system — 2.5m, 250cm,
// 2500mm, 23.75ft, 23', 6in, 6", and feet+inches combos 23'9",
// 23ft 9in, 23' 9 1/2" parse the same everywhere. A numeric
// (non-string) input is programmatic and always means metres.
// Sign is preserved; callers decide whether zero/negative is
// acceptable (dimensions refuse them, positions allow them).

export const UNIT_SYSTEMS = Object.freeze(['metric', 'imperial']);
export const DEFAULT_UNIT_SYSTEM = 'metric';

export const normalizeUnitSystem = (value) => (
  UNIT_SYSTEMS.includes(value) ? value : DEFAULT_UNIT_SYSTEM
);

export const unitSystemLabel = (system) => (
  normalizeUnitSystem(system) === 'imperial' ? 'Imperial' : 'Metric'
);

// Short label for field legends/titles: lengths are bare metres
// in Metric, feet/inches in Imperial.
export const unitSystemShortLabel = (system) => (
  normalizeUnitSystem(system) === 'imperial' ? 'ft/in' : 'm'
);

const FT = 0.3048; // exact
const IN = 0.0254; // exact

const UNIT_METRES = {
  m: 1, metre: 1, metres: 1, meter: 1, meters: 1,
  cm: 0.01, mm: 0.001,
  ft: FT, foot: FT, feet: FT, "'": FT,
  in: IN, inch: IN, inches: IN, '"': IN,
};

// One numeric term: decimal, fraction (3/4), or mixed (9 1/2).
const NUMBER = String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:\s+\d+\s*/\s*\d+)?|\d+\s*/\s*\d+`;
const TERM = new RegExp(
  String.raw`^([+-]?)\s*(${NUMBER})\s*(m|metres?|meters?|cm|mm|ft|foot|feet|in|inch|inches|'|")?$`,
  'i',
);
const FEET_INCHES = new RegExp(
  String.raw`^([+-]?)\s*(${NUMBER})\s*(?:ft|foot|feet|')\s*(${NUMBER})\s*(?:in|inch|inches|")?$`,
  'i',
);

const numberValue = (text) => {
  const parts = text.trim().split(/\s+/);
  let total = 0;
  for (const part of parts) {
    if (part.includes('/')) {
      const [num, den] = part.split('/').map(Number);
      if (!den) return null;
      total += num / den;
    } else {
      total += Number(part);
    }
  }
  return Number.isFinite(total) ? total : null;
};

export const parseLengthToMetres = (input, system = DEFAULT_UNIT_SYSTEM) => {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? input : null;
  }
  if (typeof input !== 'string') return null;
  const text = input.trim();
  if (!text) return null;
  const combo = FEET_INCHES.exec(text);
  if (combo) {
    const feet = numberValue(combo[2]);
    const inches = numberValue(combo[3]);
    if (feet === null || inches === null) return null;
    const sign = combo[1] === '-' ? -1 : 1;
    return sign * (feet * FT + inches * IN);
  }
  const term = TERM.exec(text);
  if (!term) return null;
  const value = numberValue(term[2]);
  if (value === null) return null;
  // No suffix: the plain number is in the current system's base
  // unit — metres, or feet in Imperial.
  const unit = term[3]?.toLowerCase();
  const factor = unit
    ? UNIT_METRES[unit]
    : (normalizeUnitSystem(system) === 'imperial' ? FT : 1);
  const sign = term[1] === '-' ? -1 : 1;
  return sign * value * factor;
};

// Display metres trimmed to 0.1mm — enough to show inch conversions
// (0.0254) exactly without float dust.
export const formatMetres = (value) => {
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toFixed(4)));
};

// Imperial display rounds to the nearest 1/32" (fractions reduced:
// 16/32 shows as 1/2). Round-tripping a displayed value therefore
// lands within 1/64" (~0.4mm) of the internal metres; the stored
// scene value itself is never rounded by switching systems.
export const IMPERIAL_FRACTION_DENOMINATOR = 32;

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export const formatImperialLength = (metres) => {
  if (!Number.isFinite(metres)) return '';
  const den = IMPERIAL_FRACTION_DENOMINATOR;
  const totalUnits = Math.round((Math.abs(metres) / IN) * den);
  if (!totalUnits) return '0"';
  const sign = metres < 0 ? '-' : '';
  const feet = Math.floor(totalUnits / (12 * den));
  const inchUnits = totalUnits - feet * 12 * den;
  const inches = Math.floor(inchUnits / den);
  const fracUnits = inchUnits - inches * den;
  let fraction = '';
  if (fracUnits) {
    const divisor = gcd(fracUnits, den);
    fraction = `${fracUnits / divisor}/${den / divisor}`;
  }
  const inchText = [inches || !fraction ? String(inches) : '', fraction]
    .filter(Boolean).join(' ');
  if (!feet) return `${sign}${inchText}"`;
  if (!inchUnits) return `${sign}${feet}'`;
  return `${sign}${feet}' ${inchText}"`;
};

// Length for a field/readout in the current system. Metric is the
// bare number (fields label it m); Imperial carries its own
// ft/in marks. With `withUnit`, Metric gains its " m" too, for
// status sentences. `signed` forces a leading + on positives
// (drag deltas); negatives always carry their -.
export const formatLength = (
  metres,
  system = DEFAULT_UNIT_SYSTEM,
  { withUnit = false, signed = false } = {},
) => {
  if (!Number.isFinite(metres)) return '';
  const imperial = normalizeUnitSystem(system) === 'imperial';
  const text = imperial
    ? formatImperialLength(metres)
    : formatMetres(metres) + (withUnit ? ' m' : '');
  return signed && metres >= 0 ? `+${text}` : text;
};

// A world vector as "(x, y, z)" in the current system, for status
// readouts. Metric keeps the compact 2-decimal form it always had
// (unit named once by the caller); Imperial shows ft/in per axis.
export const formatLengthVector = (vector, system = DEFAULT_UNIT_SYSTEM) => {
  if (!Array.isArray(vector)) return '(?)';
  if (normalizeUnitSystem(system) !== 'imperial') {
    return `(${vector.map((c) => Number(c).toFixed(2)).join(', ')})`;
  }
  return `(${vector.map((c) => formatImperialLength(c)).join(', ')})`;
};

// Volume readout: m³ in Metric, ft³ in Imperial.
export const formatVolume = (cubicMetres, system = DEFAULT_UNIT_SYSTEM) => {
  if (!Number.isFinite(cubicMetres)) return '';
  if (normalizeUnitSystem(system) === 'imperial') {
    const cubicFeet = cubicMetres / (FT ** 3);
    return `${Number(cubicFeet.toFixed(3))} ft³`;
  }
  return `${Number(cubicMetres.toFixed(3))} m³`;
};

// Area readout: m² in Metric, ft² (square feet) in Imperial.
// Three decimals trimmed, like volume; tiny nonzero areas keep
// three significant figures instead of rounding to 0.
export const formatArea = (squareMetres, system = DEFAULT_UNIT_SYSTEM) => {
  if (!Number.isFinite(squareMetres)) return '';
  const imperial = normalizeUnitSystem(system) === 'imperial';
  const value = imperial ? squareMetres / (FT ** 2) : squareMetres;
  const text = value !== 0 && Math.abs(value) < 0.001
    ? String(Number(value.toPrecision(3)))
    : String(Number(value.toFixed(3)));
  return `${text} ${imperial ? 'ft²' : 'm²'}`;
};

// Speed readout (walkthrough): m/s in Metric, decimal ft/s in
// Imperial (ft/in-per-second would be unreadable).
export const formatSpeed = (metresPerSecond, system = DEFAULT_UNIT_SYSTEM) => {
  if (!Number.isFinite(metresPerSecond)) return '';
  if (normalizeUnitSystem(system) === 'imperial') {
    return `${Number((metresPerSecond / FT).toFixed(2))} ft/s`;
  }
  return `${Number(metresPerSecond.toFixed(6))}m/s`;
};
