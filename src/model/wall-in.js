// Wall-In generator (pure, tested): plan the wall / ceiling /
// floor boxes that surround a reference box. The reference is
// its world axis-aligned bounding box (a rotated object/group
// walls in its world bbox, not its local orientation), so every
// generated box is axis-aligned in world space.
//
// Placement:
//   inside  — the generated boxes live inside the reference
//             bounds: the reference is the room's outer shell and
//             thickness eats inward, leaving a smaller interior.
//   outside — the boxes wrap the reference: their inner faces
//             sit on the reference bounds and thickness grows
//             outward, so the interior keeps the reference size.
//
// North is -Z, South +Z, West -X, East +X (matching the scene's
// wall naming). North/South walls span the full width; East/West
// fit between whichever of them are selected, so corners never
// overlap. Floor/Ceiling slabs span the full footprint (the
// walls' outer footprint when walls are selected) and the walls
// run between them, so nothing overlaps vertically either.

export const WALL_IN_SIDES = [
  'west', 'east', 'north', 'south', 'ceiling', 'floor',
];

export const WALL_IN_SIDE_LABELS = {
  west: 'West Wall',
  east: 'East Wall',
  north: 'North Wall',
  south: 'South Wall',
  ceiling: 'Ceiling',
  floor: 'Floor',
};

export const WALL_IN_PRESETS = [
  {
    id: 'walls',
    label: 'Walls',
    sides: ['west', 'east', 'north', 'south'],
  },
  {
    id: 'walls-ceiling',
    label: 'Walls + Ceiling',
    sides: ['west', 'east', 'north', 'south', 'ceiling'],
  },
  {
    id: 'all',
    label: 'All',
    sides: [...WALL_IN_SIDES],
  },
];

export const DEFAULT_WALL_IN_OPTIONS = {
  thickness: 0.15,
  sides: ['west', 'east', 'north', 'south'],
  placement: 'inside',
};

const EPSILON = 1e-9;

// Normalize user/dialog options into a canonical shape: known
// sides only (in WALL_IN_SIDES order, deduped), placement
// 'inside' unless exactly 'outside', thickness as given (the
// planner validates it so refusals can name the problem).
export const normalizeWallInOptions = (options = {}) => {
  const requested = new Set(
    Array.isArray(options?.sides) ? options.sides : [],
  );
  return {
    thickness: options?.thickness,
    sides: WALL_IN_SIDES.filter((side) => requested.has(side)),
    placement: options?.placement === 'outside' ? 'outside' : 'inside',
  };
};

const boxSpec = (side, min, max) => ({
  side,
  name: WALL_IN_SIDE_LABELS[side],
  position: min.map((value, axis) => (value + max[axis]) / 2),
  size: min.map((value, axis) => max[axis] - value),
  min: [...min],
  max: [...max],
});

// Plan the boxes for `bounds` ({ min, max } world bbox) under
// `options`. Returns { specs, thickness, sides, placement } or
// { error } with a user-facing refusal reason.
export const planWallIn = (bounds, options = {}) => {
  const { thickness, sides, placement } =
    normalizeWallInOptions(options);
  const min = bounds?.min;
  const max = bounds?.max;
  if (!Array.isArray(min) || !Array.isArray(max)
    || ![...min, ...max].every(Number.isFinite)) {
    return { error: 'Select an object or group with a size first' };
  }
  const size = min.map((value, axis) => max[axis] - value);
  if (size.some((value) => !(value > EPSILON))) {
    return {
      error: 'The selection is flat — Wall In needs a '
        + 'three-dimensional reference',
    };
  }
  if (!sides.length) {
    return { error: 'Choose at least one side to generate' };
  }
  if (typeof thickness !== 'number'
    || !Number.isFinite(thickness) || thickness <= 0) {
    return { error: 'Thickness must be a positive length' };
  }
  const t = thickness;
  const has = (side) => sides.includes(side);
  const anyWall = ['west', 'east', 'north', 'south'].some(has);
  const inside = placement === 'inside';

  if (inside) {
    // Opposite walls (or floor + ceiling) must leave an interior.
    if (has('west') && has('east') && 2 * t >= size[0] - EPSILON) {
      return {
        error: 'Thickness is too large — the West and East walls '
          + 'would meet in the middle',
      };
    }
    if (has('north') && has('south') && 2 * t >= size[2] - EPSILON) {
      return {
        error: 'Thickness is too large — the North and South walls '
          + 'would meet in the middle',
      };
    }
    if ((has('floor') && has('ceiling') && 2 * t >= size[1] - EPSILON)
      || ((has('floor') || has('ceiling')) && t >= size[1] - EPSILON)) {
      return {
        error: 'Thickness is too large for the reference height',
      };
    }
    if ((has('west') || has('east')) && t >= size[0] - EPSILON) {
      return {
        error: 'Thickness is too large for the reference width',
      };
    }
    if ((has('north') || has('south')) && t >= size[2] - EPSILON) {
      return {
        error: 'Thickness is too large for the reference depth',
      };
    }
  }

  // Outer footprint of the wall ring: the reference bounds
  // themselves inside, grown by the thickness outside.
  const ringMin = [...min];
  const ringMax = [...max];
  if (!inside && anyWall) {
    ringMin[0] -= t;
    ringMax[0] += t;
    ringMin[2] -= t;
    ringMax[2] += t;
  }
  // Slab footprint: cover the wall ring when walls exist, else
  // just the reference footprint (ceiling/floor-only outside).
  const slabMin = anyWall ? ringMin : min;
  const slabMax = anyWall ? ringMax : max;

  const floorTop = has('floor')
    ? (inside ? min[1] + t : min[1]) : min[1];
  const ceilingBottom = has('ceiling')
    ? (inside ? max[1] - t : max[1]) : max[1];
  if (anyWall && ceilingBottom - floorTop <= EPSILON) {
    return {
      error: 'Thickness is too large — no wall height would remain',
    };
  }

  const specs = [];
  // East/West fit between the selected North/South walls.
  const sideZMin = ringMin[2] + (has('north') ? t : 0);
  const sideZMax = ringMax[2] - (has('south') ? t : 0);
  if (has('west')) {
    specs.push(boxSpec('west',
      [ringMin[0], floorTop, sideZMin],
      [ringMin[0] + t, ceilingBottom, sideZMax]));
  }
  if (has('east')) {
    specs.push(boxSpec('east',
      [ringMax[0] - t, floorTop, sideZMin],
      [ringMax[0], ceilingBottom, sideZMax]));
  }
  if (has('north')) {
    specs.push(boxSpec('north',
      [ringMin[0], floorTop, ringMin[2]],
      [ringMax[0], ceilingBottom, ringMin[2] + t]));
  }
  if (has('south')) {
    specs.push(boxSpec('south',
      [ringMin[0], floorTop, ringMax[2] - t],
      [ringMax[0], ceilingBottom, ringMax[2]]));
  }
  if (has('ceiling')) {
    specs.push(boxSpec('ceiling',
      [slabMin[0], ceilingBottom, slabMin[2]],
      [slabMax[0], ceilingBottom + t, slabMax[2]]));
  }
  if (has('floor')) {
    specs.push(boxSpec('floor',
      [slabMin[0], floorTop - t, slabMin[2]],
      [slabMax[0], floorTop, slabMax[2]]));
  }
  if (specs.some((spec) => spec.size.some(
    (value) => !(value > EPSILON),
  ))) {
    return {
      error: 'Thickness is too large for the reference size',
    };
  }
  return { specs, thickness: t, sides, placement };
};
