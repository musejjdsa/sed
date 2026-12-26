// Duplicate naming: copies take the first free numbered suffix —
// "Box" -> "Box (1)", then "Box (2)", and so on. A source that
// already ends in a numbered suffix is treated as part of the same
// series, so duplicating "Box (1)" gives "Box (2)" (when taken
// names allow), never "Box (1) (1)". Existing names are matched
// exactly; manual rename collisions remain allowed elsewhere.

const NUMBERED_SUFFIX = /^(.*?)\s*\((\d+)\)$/;

export const nextDuplicateName = (name, existingNames = []) => {
  const source = typeof name === 'string' && name.trim()
    ? name.trim()
    : 'Item';
  const match = NUMBERED_SUFFIX.exec(source);
  const base = match?.[1]?.trim() || source;
  const taken = new Set(existingNames);
  let number = 1;
  while (taken.has(`${base} (${number})`)) number += 1;
  return `${base} (${number})`;
};
