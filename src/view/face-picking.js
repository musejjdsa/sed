// Screen-space picking helpers for edge-on faces. In an orthographic
// side view a face whose plane is perpendicular to the image plane
// (e.g. a cube's top face from the front) projects to a thin sliver
// that a raycast almost never hits, so Face mode also considers
// faces whose projected polygon passes within a few pixels of the
// cursor. Pure math, no Three.js/DOM, so it is unit-testable.

export const EDGE_ON_TOLERANCE_PX = 3;
// |normal . viewDir| below this counts as edge-on (normal within
// ~6 degrees of perpendicular to the viewing direction).
export const EDGE_ON_DOT = 0.1;

export const isEdgeOn = (normal, viewDir) => Math.abs(
  normal[0] * viewDir[0] + normal[1] * viewDir[1] + normal[2] * viewDir[2],
) < EDGE_ON_DOT;

export const pointSegmentDistance = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq
    ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq))
    : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

// Distance from a point to a projected polygon: 0 inside, otherwise
// the nearest edge segment. Edge-on faces project to a sliver whose
// interior test is meaningless, but the segment distance still
// measures how close the cursor is to the visible line of the face.
export const polygonScreenDistance = (px, py, polygon) => {
  if (!polygon.length) return Infinity;
  let inside = false;
  let nearest = Infinity;
  polygon.forEach(([ax, ay], i) => {
    const [bx, by] = polygon[(i + 1) % polygon.length];
    nearest = Math.min(nearest, pointSegmentDistance(px, py, ax, ay, bx, by));
    if ((ay > py) !== (by > py)
      && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) {
      inside = !inside;
    }
  });
  return inside ? 0 : nearest;
};

// Edge-on faces within tolerance of the cursor, ordered for
// hover/click/cycling. Candidates: { nodeId, index, polygon:
// [[x, y], ...], edgeOn, camDist }. Only edge-on candidates
// compete — face-on faces are the raycast's job, so normal picking
// is untouched. Screen distance first; near-ties go to the face
// closest to the camera.
export const pickEdgeOnFaces = (candidates, px, py, tolerancePx = EDGE_ON_TOLERANCE_PX) => (
  candidates
    .filter((candidate) => candidate.edgeOn)
    .map((candidate) => ({
      ...candidate,
      dist: polygonScreenDistance(px, py, candidate.polygon),
    }))
    .filter((candidate) => candidate.dist <= tolerancePx)
    .sort((a, b) => {
      const bucketA = Math.floor(a.dist / 0.5);
      const bucketB = Math.floor(b.dist / 0.5);
      if (bucketA !== bucketB) return bucketA - bucketB;
      return (a.camDist ?? Infinity) - (b.camDist ?? Infinity);
    })
);

export const pickEdgeOnFace = (candidates, px, py, tolerancePx = EDGE_ON_TOLERANCE_PX) => (
  pickEdgeOnFaces(candidates, px, py, tolerancePx)[0] ?? null
);
