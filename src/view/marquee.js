// Marquee (rubber-band) selection helpers. Pure screen-space math,
// no Three.js/DOM, so inclusion is unit-testable: the view projects
// candidate points (vertices, edge midpoints, face/object centroids)
// to pane pixels and asks which fall inside the dragged rectangle.

export const MARQUEE_THRESHOLD_PX = 4;

// Rectangle from two drag corners, normalized so x0<=x1, y0<=y1
// (dragging up/left works the same as down/right).
export const normalizeRect = (x0, y0, x1, y1) => ({
  x0: Math.min(x0, x1),
  y0: Math.min(y0, y1),
  x1: Math.max(x0, x1),
  y1: Math.max(y0, y1),
});

export const rectWidth = (rect) => rect.x1 - rect.x0;
export const rectHeight = (rect) => rect.y1 - rect.y0;

// A drag counts as a marquee (not a click) once either dimension
// passes the threshold.
export const isMarqueeDrag = (rect) => (
  rectWidth(rect) >= MARQUEE_THRESHOLD_PX
  || rectHeight(rect) >= MARQUEE_THRESHOLD_PX
);

// Inclusive bounds: a point exactly on the rectangle edge counts.
export const pointInRect = (x, y, rect) => (
  x >= rect.x0 && x <= rect.x1 && y >= rect.y0 && y <= rect.y1
);

// Candidates are { x, y, behind?, ...payload }; behind-camera points
// (perspective projection flips them) never select. Returns the
// payload objects inside the rectangle, order preserved.
export const candidatesInRect = (candidates, rect) => candidates.filter(
  (candidate) => !candidate.behind
    && pointInRect(candidate.x, candidate.y, rect),
);
