// Visibility for the cleave SVG overlay. The overlay root is an
// SVG element, and assigning its `hidden` property does not
// reliably hide it (that reflection is an HTMLElement behavior;
// on SVG it can leave the drawn ghost/placed markers and dotted
// line on screen after the cleave completes or is undone). Hide
// explicitly: `hidden` attribute plus inline display:none on the
// root and every child, so no stale marker can survive a clear.

export const hideCleaveOverlay = (root, line, points, extras) => {
  root.setAttribute('hidden', '');
  root.style.display = 'none';
  if (line) line.style.display = 'none';
  for (const point of points ?? []) point.style.display = 'none';
  for (const extra of extras ?? []) extra.style.display = 'none';
};

export const showCleaveOverlay = (root) => {
  root.removeAttribute('hidden');
  root.style.display = '';
};
