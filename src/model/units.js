// Unit-aware length parsing for inspector fields. Scene units are
// metres; fields accept a plain number (metres) or a suffixed value
// — 2.5m, 250cm, 2500mm, 23.75ft, 23', 6in, 6", and feet+inches
// combos 23'9", 23ft 9in, 23' 9 1/2". Returns metres, or null when
// the text is not a length. Sign is preserved; callers decide
// whether zero/negative is acceptable (dimensions refuse them,
// positions allow them).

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

export const parseLengthToMetres = (input) => {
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
  const unit = (term[3] ?? 'm').toLowerCase();
  const sign = term[1] === '-' ? -1 : 1;
  return sign * value * UNIT_METRES[unit];
};

// Display metres trimmed to 0.1mm — enough to show inch conversions
// (0.0254) exactly without float dust.
export const formatMetres = (value) => {
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toFixed(4)));
};
