// Cleave math. Pure helpers, no DOM/Three.js. Object cleave is
// JED's sector cleave: a straight line dragged in an orthographic
// pane, extruded along the view direction into a cutting plane
// { normal, w } with normal · p = w; the normal points LEFT of
// the drag direction, so the positive half-space is the piece on
// the left of the line. Face cleave is two-point: a ghost vertex
// rides the nearest visible edge of the selected face, click
// places it, click a second edge point and the face splits
// between them (operations.cleaveFaceBetween).

import { snapInPlane, snapValue } from './operations.js';
import { isWatertight, signedVolume } from './mesh-data.js';
import { cloneFaceTexture } from './textures.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const scale = (a, s) => a.map((c) => c * s);
const normalize = (a) => {
  const length = Math.hypot(...a);
  return length > 1e-12 ? scale(a, 1 / length) : null;
};

// Cutting plane for a dragged line from world point `a` to `b` in a
// pane whose out-of-screen direction (scene toward camera) is
// `outDir`. The plane contains the line and the view direction.
// Null when the line is degenerate (zero length, or parallel to the
// view direction — can't happen for a line dragged in the pane).
export const cleavePlaneFromLine = (a, b, outDir) => {
  const normal = normalize(cross(outDir, sub(b, a)));
  if (!normal) return null;
  return { normal, w: dot(normal, a) };
};

// Signed distance from a point to a cleave plane (positive = left
// of the drag / cleaved-off side).
export const planeDistance = (plane, point) => dot(plane.normal, point) - plane.w;

// --- Alt edge-intersection snap ---------------------------------------------
// Holding Alt while cleaving snaps to where two edges CROSS on
// screen in the active ortho pane — a purely visual intersection
// (the edges need not touch in 3D; e.g. a back edge crossing a
// front edge in Front view). Edges arrive projected:
// { nodeId, a, b, ax, ay, bx, by, visible?, primary? } in pane
// pixels. `primary` marks edges the snapped point must lie on
// (the armed face's edges in Face mode; unused in Object mode,
// where the endpoint is free in the view plane).

// Intersection of two screen-space segments, or null. Parallel
// and collinear-overlapping segments have no unique crossing
// point, so they never snap. Returns { x, y, t, u } with t along
// the first segment, u along the second, both in [0, 1].
export const segmentIntersection2D = (e1, e2) => {
  const d1x = e1.bx - e1.ax;
  const d1y = e1.by - e1.ay;
  const d2x = e2.bx - e2.ax;
  const d2y = e2.by - e2.ay;
  const denom = d1x * d2y - d1y * d2x;
  const lengths = Math.hypot(d1x, d1y) * Math.hypot(d2x, d2y);
  // |denom| / lengths = |sin(angle)|: near-parallel crossings are
  // numerically meaningless (and collinear overlaps have none).
  if (!(lengths > 0) || Math.abs(denom) <= lengths * 1e-9) return null;
  const rx = e2.ax - e1.ax;
  const ry = e2.ay - e1.ay;
  const t = (rx * d2y - ry * d2x) / denom;
  const u = (rx * d1y - ry * d1x) / denom;
  const EPS = 1e-9;
  if (t < -EPS || t > 1 + EPS || u < -EPS || u > 1 + EPS) return null;
  const tc = Math.min(1, Math.max(0, t));
  return {
    x: e1.ax + d1x * tc,
    y: e1.ay + d1y * tc,
    t: tc,
    u: Math.min(1, Math.max(0, u)),
  };
};

const sameEdge = (e1, e2) => e1.nodeId === e2.nodeId
  && ((e1.a === e2.a && e1.b === e2.b)
    || (e1.a === e2.b && e1.b === e2.a));

// Two edges of one object sharing a vertex only ever meet AT that
// vertex (vertex/corner snap territory), never cross elsewhere.
const sharesVertex = (e1, e2) => e1.nodeId === e2.nodeId
  && (e1.a === e2.a || e1.a === e2.b || e1.b === e2.a || e1.b === e2.b);

const atEndpoint = (t) => t <= 1e-9 || t >= 1 - 1e-9;

// Nearest projected edge intersection to a pane pixel, within
// `thresholdPx`. Efficiency: a crossing within the threshold of
// the cursor lies on both segments, so each segment passes
// within the threshold of the cursor — prefiltering by
// point-to-segment distance leaves only a handful of candidates
// to pair up, however large the scene. Pairs sharing a vertex,
// the same edge twice, and endpoint-on-endpoint meetings
// (coincident corners — vertex snap) are excluded; a T-junction
// (one edge's endpoint on another's interior) still counts.
// When any edge is flagged `primary`, only crossings involving a
// primary edge count and the result is oriented with the primary
// edge first (`t` along it). `accept(hit)` lets the caller apply
// occlusion at the crossing point; rejected crossings fall
// through to the next-nearest. Returns { kind: 'intersection',
// x, y, dist, t, u, edge, otherEdge, label } or null.
export const nearestEdgeIntersection2D = (px, py, edges, {
  thresholdPx = 16,
  accept = null,
} = {}) => {
  const near = [];
  for (const edge of edges ?? []) {
    if (edge.visible === false) continue;
    const hit = nearestPointOnSegment2D(
      px, py, edge.ax, edge.ay, edge.bx, edge.by,
    );
    if (hit.dist <= thresholdPx) near.push(edge);
  }
  const anyPrimary = near.some((edge) => edge.primary)
    || (edges ?? []).some((edge) => edge.primary && edge.visible !== false);
  let best = null;
  for (let i = 0; i < near.length; i += 1) {
    for (let j = i + 1; j < near.length; j += 1) {
      let e1 = near[i];
      let e2 = near[j];
      if (sameEdge(e1, e2) || sharesVertex(e1, e2)) continue;
      if (anyPrimary && !e1.primary && !e2.primary) continue;
      // Orient primary-first so t runs along the primary edge.
      if (e2.primary && !e1.primary) [e1, e2] = [e2, e1];
      const hit = segmentIntersection2D(e1, e2);
      if (!hit) continue;
      if (atEndpoint(hit.t) && atEndpoint(hit.u)) continue;
      const dist = Math.hypot(hit.x - px, hit.y - py);
      if (dist > thresholdPx) continue;
      if (best && dist >= best.dist) continue;
      const candidate = {
        kind: 'intersection',
        x: hit.x,
        y: hit.y,
        dist,
        t: hit.t,
        u: hit.u,
        edge: e1,
        otherEdge: e2,
        label: 'edge intersection',
      };
      if (accept && !accept(candidate)) continue;
      best = candidate;
    }
  }
  return best;
};

// Object-cleave endpoint snap. Candidates are projected snap
// points from the selected object(s): { kind: 'vertex' |
// 'midpoint', x, y, world, label, nodeId?, index?, edge? } in
// pane pixels (the caller applies occlusion, so only visible
// vertices/midpoints arrive). Priority is deliberate and does
// not need Shift any more: a vertex within 14px wins, then an
// edge midpoint (exactly 50%) within 12px, then — Shift only —
// alignment: one in-plane coordinate takes a vertex's matching
// coordinate when the cursor is within 12px of that vertex's
// screen row/column (the other coordinate stays free, as Shift
// endpoints always have). Grid snap is the fallback; with it
// off the endpoint is free. Holding Alt overrides everything:
// a precomputed edge-intersection candidate (`intersection`,
// nearestEdgeIntersection2D + world point, caller-supplied)
// within its threshold wins over vertex/midpoint/alignment/grid.
// Returns { world, snap } where snap names the kind for the
// marker/status: 'intersection' | 'vertex' | 'midpoint' |
// 'alignment' | 'grid' | 'free'.
export const resolveObjectCleaveEndpoint = (point, {
  px, py, candidates = [], axes = null, cell = 1,
  gridSnap = true, shiftKey = false, altKey = false,
  intersection = null, intersectionThresholdPx = 16,
  vertexThresholdPx = 14, midpointThresholdPx = 12,
  alignmentThresholdPx = 12,
} = {}) => {
  if (altKey && intersection?.world
    && Math.hypot(intersection.x - px, intersection.y - py)
      <= intersectionThresholdPx) {
    return {
      world: [...intersection.world],
      snap: { ...intersection, kind: 'intersection', label: 'edge intersection' },
    };
  }
  const nearest = (kind, thresholdPx) => {
    let best = null;
    for (const candidate of candidates) {
      if (candidate.kind !== kind || !candidate.world) continue;
      const dist = Math.hypot(candidate.x - px, candidate.y - py);
      if (dist <= thresholdPx && (!best || dist < best.dist)) {
        best = { ...candidate, dist };
      }
    }
    return best;
  };
  const vertex = nearest('vertex', vertexThresholdPx);
  if (vertex) return { world: [...vertex.world], snap: vertex };
  const midpoint = nearest('midpoint', midpointThresholdPx);
  if (midpoint) return { world: [...midpoint.world], snap: midpoint };
  if (shiftKey && axes?.length === 2) {
    // Alignment: nearest vertex row/column. Screen x is the
    // u-axis coordinate and screen y the v-axis one (sign flips
    // in Rear/Left/Top views don't matter — matching the screen
    // coordinate matches the world coordinate).
    let best = null;
    for (const candidate of candidates) {
      if (candidate.kind !== 'vertex' || !candidate.world) continue;
      const options = [
        { axis: axes[0], dist: Math.abs(candidate.x - px) },
        { axis: axes[1], dist: Math.abs(candidate.y - py) },
      ];
      for (const option of options) {
        if (option.dist > alignmentThresholdPx) continue;
        if (!best || option.dist < best.dist) {
          best = { ...option, candidate };
        }
      }
    }
    if (best) {
      const world = [...point];
      world[best.axis] = best.candidate.world[best.axis];
      return {
        world,
        snap: {
          kind: 'alignment',
          axis: best.axis,
          value: best.candidate.world[best.axis],
          label: best.candidate.label,
          nodeId: best.candidate.nodeId,
          index: best.candidate.index,
          sourceWorld: [...best.candidate.world],
          dist: best.dist,
        },
      };
    }
    return { world: [...point], snap: { kind: 'free', label: 'free' } };
  }
  if (gridSnap && axes && cell > 0) {
    return {
      world: snapInPlane(point, axes, cell),
      snap: { kind: 'grid', label: 'grid' },
    };
  }
  return { world: [...point], snap: { kind: 'free', label: 'free' } };
};

// Status text for a snapped object-cleave endpoint.
export const objectCleaveSnapStatus = (endpoint) => {
  const snap = endpoint?.snap;
  if (!snap) return 'Cleave: drag a line across the selection';
  if (snap.kind === 'alignment') {
    const value = Number(snap.value.toFixed(6));
    return `Snap ${'XYZ'[snap.axis]} = ${value} (${snap.label})`;
  }
  if (snap.kind === 'grid') return 'Snap grid';
  if (snap.kind === 'free') return 'Cleave: drag a line across the selection';
  return `Snap ${snap.label}`;
};

// --- two-point face cleave --------------------------------------------------

// Closest point on a 2D segment to a pane pixel: parameter t
// (0 at a, 1 at b, clamped), the point, and the pixel distance.
export const nearestPointOnSegment2D = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0
    ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / lengthSq))
    : 0;
  const x = ax + dx * t;
  const y = ay + dy * t;
  return { t, x, y, dist: Math.hypot(px - x, py - y) };
};

// Ghost-vertex candidate: the nearest point on any of `edges`
// (screen-space { a, b, ax, ay, bx, by, visible }) to a pane
// pixel. Occluded edges (visible === false, set by the view from
// its depth test) never win — in Solids/Rendered the ghost rides
// the nearest VISIBLE edge; Wireframe marks everything visible.
// No distance limit: however far the cursor is, the ghost clamps
// onto the nearest edge, per spec. Null when no edge is visible.
export const nearestEdgePoint2D = (px, py, edges) => {
  let best = null;
  for (const edge of edges ?? []) {
    if (edge.visible === false) continue;
    const hit = nearestPointOnSegment2D(px, py, edge.ax, edge.ay, edge.bx, edge.by);
    if (!best || hit.dist < best.dist) best = { ...edge, ...hit };
  }
  return best;
};

// Snap a ghost point's parameter along its edge. Shift: snap to
// an existing vertex when the cursor is within `vertexThresholdPx`
// of an endpoint on screen (corner-to-corner cleaves). Grid snap
// (ortho panes, `axes` given): snap the world point's in-plane
// coordinates to grid lines, then project back onto the edge —
// the ghost stays ON the edge, at the nearest grid-aligned spot.
// Grid snap without axes (Perspective): snap the distance along
// the edge from `a` to whole grid cells. Returns the adjusted t.
export const snapEdgeParameter = ({
  a, b, t, px, py, ax, ay, bx, by,
  axes = null, cell = 1, gridSnap = true, shiftKey = false,
  vertexThresholdPx = 24,
}) => {
  if (shiftKey) {
    if (Math.hypot(px - ax, py - ay) <= vertexThresholdPx) return 0;
    if (Math.hypot(px - bx, py - by) <= vertexThresholdPx) return 1;
    return t;
  }
  if (!gridSnap || !(cell > 0)) return t;
  const point = a.map((c, axis) => c + (b[axis] - c) * t);
  if (axes?.length) {
    const snapped = snapInPlane(point, axes, cell);
    const edge = sub(b, a);
    const lengthSq = dot(edge, edge);
    if (lengthSq <= 0) return t;
    return Math.min(1, Math.max(0, dot(sub(snapped, a), edge) / lengthSq));
  }
  const length = Math.hypot(...sub(b, a));
  if (length <= 0) return t;
  return Math.min(1, Math.max(0, snapValue(t * length, cell) / length));
};

// Midpoint snap for the ghost point: when the ghost's screen
// position is within `thresholdPx` of the hovered edge's screen
// midpoint, snap exactly to t = 0.5 — start a cleave at the 50%
// point of any edge, whatever the grid says. Distance is measured
// from the ghost (the cursor projected onto the edge), not the
// raw cursor, so hovering near the edge's middle from any offset
// counts. An edge that projects to a point (edge-on) never
// midpoint-snaps: its midpoint is screen-coincident with every t.
// Returns { kind: 'midpoint', t: 0.5, dist } or null.
export const midpointSnapEdgeParameter = ({
  t, ax, ay, bx, by, thresholdPx = 12,
}) => {
  const lengthPx = Math.hypot(bx - ax, by - ay);
  if (lengthPx <= 1e-9) return null;
  const dist = Math.hypot(
    ax + (bx - ax) * t - (ax + bx) / 2,
    ay + (by - ay) * t - (ay + by) / 2,
  );
  return dist <= thresholdPx + 1e-9
    ? { kind: 'midpoint', t: 0.5, dist } : null;
};

// Resolve the ghost point's final parameter along its edge, with
// snap priority: Alt edge-intersection snap wins over everything
// while Alt is held; then Shift corner snap and Shift alignment
// snap whenever Shift is held and a candidate exists; otherwise
// the midpoint snap wins over grid snap when the ghost is near
// the edge's midpoint; grid snap (snapEdgeParameter) is the
// fallback. Midpoint also applies under Shift when no
// corner/alignment candidate exists, and regardless of the
// grid-snap toggle (like the Shift snaps, it is an object snap,
// not a grid snap). `alignmentSnap` / `intersectionSnap` are
// precomputed candidates (or null); the caller computes them
// because sourcing their edges/vertices needs the view's
// occlusion test. `intersectionSnap.t` is along THIS edge (the
// caller re-aims the ghost at the crossing's primary edge
// first). Returns { t, snap } where snap is null for plain
// grid/free placement, else { kind: 'intersection' | 'corner' |
// 'alignment' | 'midpoint', ... }.
export const resolveFaceCleaveSnap = ({
  a, b, t, px, py, ax, ay, bx, by,
  axes = null, cell = 1, gridSnap = true, shiftKey = false,
  altKey = false, intersectionSnap = null,
  alignmentSnap = null, vertexThresholdPx = 24,
  midpointThresholdPx = 12,
}) => {
  if (altKey && intersectionSnap) {
    return {
      t: intersectionSnap.t,
      snap: { kind: 'intersection', ...intersectionSnap },
    };
  }
  if (shiftKey) {
    if (Math.hypot(px - ax, py - ay) <= vertexThresholdPx) {
      return { t: 0, snap: { kind: 'corner', t: 0 } };
    }
    if (Math.hypot(px - bx, py - by) <= vertexThresholdPx) {
      return { t: 1, snap: { kind: 'corner', t: 1 } };
    }
    if (alignmentSnap) {
      return {
        t: alignmentSnap.t,
        snap: { kind: 'alignment', ...alignmentSnap },
      };
    }
  }
  const midpoint = midpointSnapEdgeParameter({
    t, ax, ay, bx, by, thresholdPx: midpointThresholdPx,
  });
  if (midpoint) return { t: midpoint.t, snap: midpoint };
  return {
    t: snapEdgeParameter({
      a, b, t, px, py, ax, ay, bx, by,
      // Shift with no candidate stays free (no grid), as before.
      axes, cell, gridSnap: gridSnap && !shiftKey, shiftKey: false,
    }),
    snap: null,
  };
};

// Shift alignment snap for the ghost point: solve the edge
// parameter where one world coordinate of the new vertex matches
// the same coordinate of a vertex that is NOT on this edge (the
// endpoints, and any vertex lying on the segment itself, are
// excluded — Sampson: match X/Y/Z of a vertex on another edge).
// `vertices` are the target object's vertices as
// { index, world, x, y, face } (x/y pane pixels, face = belongs
// to the cleaved face). `axes` are the coordinates eligible for
// matching: the view-plane axes in an ortho pane (Front: X or Y),
// all three in Perspective. A candidate wins when its snapped
// ghost position is within `thresholdPx` screen pixels of the
// current ghost position; face vertices get a small priority
// bonus over other object vertices. Returns
// { t, axis, value, vertexIndex, dist } or null.
export const alignmentSnapEdgeParameter = ({
  a, b, t, ax, ay, bx, by,
  vertices = [], axes = [0, 1, 2], edgeIndices = [],
  thresholdPx = 18,
}) => {
  const edge = sub(b, a);
  const lengthSq = dot(edge, edge);
  if (lengthSq <= 0) return null;
  const ghostX = ax + (bx - ax) * t;
  const ghostY = ay + (by - ay) * t;
  const excluded = new Set(edgeIndices);
  let best = null;
  for (const vertex of vertices) {
    if (excluded.has(vertex.index)) continue;
    // A vertex lying ON this segment is on the same edge, even
    // if it isn't an endpoint (split vertices along the edge).
    const along = dot(sub(vertex.world, a), edge) / lengthSq;
    if (along > 1e-9 && along < 1 - 1e-9) {
      const closest = a.map((c, axis) => c + edge[axis] * along);
      if (Math.hypot(...sub(vertex.world, closest)) <= 1e-7) continue;
    }
    for (const axis of axes) {
      if (Math.abs(edge[axis]) <= 1e-12) continue; // coordinate constant along edge
      const candidateT = (vertex.world[axis] - a[axis]) / edge[axis];
      if (candidateT < 0 || candidateT > 1) continue;
      const x = ax + (bx - ax) * candidateT;
      const y = ay + (by - ay) * candidateT;
      const dist = Math.hypot(x - ghostX, y - ghostY);
      if (dist > thresholdPx) continue;
      const score = dist + (vertex.face ? 0 : 4);
      if (!best || score < best.score) {
        best = {
          t: candidateT,
          axis,
          value: vertex.world[axis],
          vertexIndex: vertex.index,
          dist,
          score,
        };
      }
    }
  }
  if (!best) return null;
  const { score, ...result } = best;
  return result;
};

// --- polygon-clipping object cleave -----------------------------------------
// Object cleave used to subtract a half-space box through the mask
// CSG, which triangulated EVERY face of both halves. A plane cut
// doesn't need that: clip each face polygon against the plane
// (Sutherland-Hodgman), keep untouched faces exactly as they were
// (quads stay quads), insert vertices only where edges cross the
// plane, then cap the opening. The cap boundary is read off the
// clipped half itself: directed edges with no opposite partner
// whose endpoints both lie in the plane form the cap loop(s) —
// several loops when a non-convex solid is cut in disjoint places.
// Returns { negative, positive, capLoops: { negative, positive } }
// (negative = planeDistance < 0 side, positive = left-of-drag
// side), or null when the plane doesn't cut the mesh or the clip
// can't produce a clean result (caller may fall back to CSG).

const CLIP_EPS = 1e-9;
// Vertices this close to the plane count as ON it. Exported
// coordinates are rounded to 6 decimals and a snapped cleave
// endpoint can sit a few microns from the cap vertices it
// geometrically lies on (Sampson's second Box 2 cleave: the
// plane through vertex 11 left vertices 7/8 9.8e-6 off-plane,
// and the resulting micron slivers failed the clip). 2e-5 m is
// well below the 1e-4 weld epsilon and any deliberate feature.
const PLANE_EPS = 2e-5;

const newellNormal = (points) => {
  const n = [0, 0, 0];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    n[0] += (p[1] - q[1]) * (p[2] + q[2]);
    n[1] += (p[2] - q[2]) * (p[0] + q[0]);
    n[2] += (p[0] - q[0]) * (p[1] + q[1]);
  });
  return n;
};

// Ear-clip a simple planar polygon (items with .point) into
// triangles of items. Only used for non-convex cap loops; convex
// caps stay a single polygon face. Null when no ear can be found
// (degenerate/self-touching loop).
const triangulateCapLoop = (items, planeNormal) => {
  const seed = Math.abs(planeNormal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(seed, planeNormal));
  const v = cross(planeNormal, u);
  const pts = items.map((item) => [dot(item.point, u), dot(item.point, v)]);
  const signedArea2 = pts.reduce((sum, p, i) => {
    const q = pts[(i + 1) % pts.length];
    return sum + p[0] * q[1] - q[0] * p[1];
  }, 0);
  const orientation = signedArea2 >= 0 ? 1 : -1;
  const cross2 = (a, b, c) => (
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  ) * orientation;
  // Boundary counts as blocking (reflex vertex on the diagonal).
  const inTriangle = (p, a, b, c) => (
    cross2(a, b, p) >= -CLIP_EPS
    && cross2(b, c, p) >= -CLIP_EPS
    && cross2(c, a, p) >= -CLIP_EPS
  );
  const remaining = items.map((_, i) => i);
  const triangles = [];
  while (remaining.length > 3) {
    let clippedEar = false;
    for (let i = 0; i < remaining.length; i += 1) {
      const prev = remaining[(i + remaining.length - 1) % remaining.length];
      const curr = remaining[i];
      const next = remaining[(i + 1) % remaining.length];
      if (cross2(pts[prev], pts[curr], pts[next]) <= CLIP_EPS) continue;
      const blocked = remaining.some((other) => (
        other !== prev && other !== curr && other !== next
        && inTriangle(pts[other], pts[prev], pts[curr], pts[next])
      ));
      if (blocked) continue;
      triangles.push([items[prev], items[curr], items[next]]);
      remaining.splice(i, 1);
      clippedEar = true;
      break;
    }
    if (!clippedEar) return null;
  }
  triangles.push(remaining.map((i) => items[i]));
  return triangles;
};

export const clipMeshByPlane = (mesh, plane) => {
  const normal = plane?.normal ? normalize(plane.normal) : null;
  if (!normal || !mesh?.vertices?.length || !mesh?.faces?.length) return null;
  // Re-express w for the unit normal.
  const unitPlane = { normal, w: plane.w / Math.hypot(...plane.normal) };
  const distances = mesh.vertices.map((v) => {
    const d = planeDistance(unitPlane, v);
    return Math.abs(d) <= PLANE_EPS ? 0 : d;
  });
  const hasPositive = distances.some((d) => d > CLIP_EPS);
  const hasNegative = distances.some((d) => d < -CLIP_EPS);
  if (!hasPositive || !hasNegative) return null; // miss or tangent

  const vertexItem = (index) => ({
    key: `v:${index}`,
    index,
    point: mesh.vertices[index],
    d: distances[index],
  });
  // One shared item per crossed original edge, so neighbouring
  // faces weld at the same vertex. A crossing at an endpoint
  // reuses that vertex instead of creating a duplicate.
  const intersectionCache = new Map();
  const intersectionItem = (a, b) => {
    if (Math.abs(distances[a]) <= CLIP_EPS) return vertexItem(a);
    if (Math.abs(distances[b]) <= CLIP_EPS) return vertexItem(b);
    const key = a < b ? `e:${a}:${b}` : `e:${b}:${a}`;
    if (!intersectionCache.has(key)) {
      const t = distances[a] / (distances[a] - distances[b]);
      intersectionCache.set(key, {
        key,
        index: null,
        point: mesh.vertices[a].map(
          (c, axis) => c + (mesh.vertices[b][axis] - c) * t,
        ),
        d: 0,
      });
    }
    return intersectionCache.get(key);
  };

  const cleanRing = (ring) => {
    const out = [];
    for (const item of ring) {
      if (!out.length || out[out.length - 1].key !== item.key) out.push(item);
    }
    while (out.length > 1 && out[0].key === out[out.length - 1].key) out.pop();
    return out;
  };
  const ringArea = (ring) => Math.hypot(...newellNormal(
    ring.map((item) => item.point),
  )) / 2;

  // Sutherland-Hodgman clip of one face ring to a half-space
  // (sign -1 keeps d <= 0, +1 keeps d >= 0).
  const clipRing = (ring, sign) => {
    const inside = (item) => sign * item.d >= -CLIP_EPS;
    const out = [];
    ring.forEach((curr, i) => {
      const prev = ring[(i + ring.length - 1) % ring.length];
      if (inside(curr)) {
        if (!inside(prev)) out.push(intersectionItem(prev.index, curr.index));
        out.push(curr);
      } else if (inside(prev)) {
        out.push(intersectionItem(prev.index, curr.index));
      }
    });
    return cleanRing(out);
  };


  // A non-convex face can clip into several pieces joined by a
  // degenerate bridge along the plane (a U-shaped face cut through
  // both arms): the Sutherland ring walks out along the plane and
  // back over itself. Split ring edges at ring vertices lying on
  // them (the bridge endpoints), then decompose at repeated
  // vertices into simple cycles; degenerate bridge cycles drop.
  const splitClippedRing = (ring) => {
    let work = [...ring];
    for (let pass = 0; pass < work.length + 2; pass += 1) {
      let inserted = false;
      for (let i = 0; i < work.length && !inserted; i += 1) {
        const a = work[i];
        const b = work[(i + 1) % work.length];
        if (Math.abs(a.d) > CLIP_EPS || Math.abs(b.d) > CLIP_EPS) continue;
        const edge = sub(b.point, a.point);
        const lengthSq = dot(edge, edge);
        if (lengthSq <= CLIP_EPS) continue;
        for (const item of work) {
          if (item.key === a.key || item.key === b.key) continue;
          if (Math.abs(item.d) > CLIP_EPS) continue;
          const t = dot(sub(item.point, a.point), edge) / lengthSq;
          if (t <= CLIP_EPS || t >= 1 - CLIP_EPS) continue;
          const closest = a.point.map((c, axis) => c + edge[axis] * t);
          if (Math.hypot(...sub(item.point, closest)) > 1e-7) continue;
          work = [...work.slice(0, i + 1), item, ...work.slice(i + 1)];
          inserted = true;
          break;
        }
      }
      if (!inserted) break;
    }
    const pieces = [];
    const decompose = (cycle) => {
      const seen = new Map();
      for (let j = 0; j < cycle.length; j += 1) {
        if (seen.has(cycle[j].key)) {
          const i = seen.get(cycle[j].key);
          decompose(cycle.slice(i, j));
          decompose([...cycle.slice(0, i + 1), ...cycle.slice(j + 1)]);
          return;
        }
        seen.set(cycle[j].key, j);
      }
      if (cycle.length >= 3 && ringArea(cycle) > CLIP_EPS) pieces.push(cycle);
    };
    decompose(work);
    return pieces.length ? pieces : null;
  };

  const buildHalf = (sign) => {
    const faces = []; // { ring, materialId, faceTexture } — cap faces get null
    // (object default); clipped pieces inherit the source face's.
    mesh.faces.forEach((face, faceIndex) => {
      const materialId = mesh.faceMaterials?.[faceIndex] ?? null;
      const faceTexture = cloneFaceTexture(mesh.faceTextures?.[faceIndex]);
      const ring = face.map(vertexItem);
      const ds = ring.map((item) => item.d);
      const coplanar = ds.every((d) => Math.abs(d) <= CLIP_EPS);
      if (coplanar) {
        // A face lying in the plane belongs to the half its solid
        // is on: outward normal aligned with the plane normal
        // means the solid (and the face) is on the negative side.
        const facing = dot(newellNormal(ring.map((item) => item.point)), normal);
        const owner = facing > 0 ? -1 : 1;
        if (owner === sign) faces.push({ ring, materialId, faceTexture });
        return;
      }
      const crosses = ds.some((d) => d > CLIP_EPS)
        && ds.some((d) => d < -CLIP_EPS);
      if (!crosses) {
        // Entirely on one side (possibly touching): preserved
        // exactly, original vertex indices and all.
        if (ds.every((d) => sign * d >= -CLIP_EPS)) {
          faces.push({ ring, materialId, faceTexture });
        }
        return;
      }
      const clipped = clipRing(ring, sign);
      if (clipped.length < 3) return;
      // Non-convex faces may clip into several pieces joined by a
      // bridge along the plane; decompose into simple faces.
      const pieces = splitClippedRing(clipped);
      if (!pieces) {
        faces.failed = true;
        return;
      }
      faces.push(...pieces.map((piece) => ({ ring: piece, materialId, faceTexture })));
    });
    if (faces.failed) return null;
    if (!faces.length) return null;

    // Cap boundary: directed edges of the clipped half with no
    // opposite partner, both endpoints in the plane.
    const directed = new Map();
    for (const { ring } of faces) {
      ring.forEach((item, i) => {
        const next = ring[(i + 1) % ring.length];
        const key = `${item.key}>${next.key}`;
        directed.set(key, (directed.get(key) ?? 0) + 1);
      });
    }
    const boundary = []; // { from, to } items
    const itemByKey = new Map();
    for (const { ring } of faces) {
      ring.forEach((item, i) => {
        const next = ring[(i + 1) % ring.length];
        itemByKey.set(item.key, item);
        if (Math.abs(item.d) > CLIP_EPS || Math.abs(next.d) > CLIP_EPS) return;
        if (directed.get(`${next.key}>${item.key}`)) return;
        boundary.push({ from: item, to: next });
      });
    }
    if (!boundary.length) return null;

    // Group boundary edges into loops by following directed
    // edges. Branching (a vertex with several outgoing boundary
    // edges, e.g. tangent contacts) consumes edges greedily;
    // anything left open fails the clip.
    const outgoing = new Map();
    boundary.forEach((edge, i) => {
      if (!outgoing.has(edge.from.key)) outgoing.set(edge.from.key, []);
      outgoing.get(edge.from.key).push(i);
    });
    const used = new Set();
    const loops = [];
    for (let start = 0; start < boundary.length; start += 1) {
      if (used.has(start)) continue;
      const loop = [];
      let edgeIndex = start;
      while (!used.has(edgeIndex)) {
        used.add(edgeIndex);
        const edge = boundary[edgeIndex];
        loop.push(edge.from);
        const nextCandidates = (outgoing.get(edge.to.key) ?? [])
          .filter((i) => !used.has(i));
        if (!nextCandidates.length) {
          if (edge.to.key !== loop[0].key) return null; // open chain
          break;
        }
        edgeIndex = nextCandidates[0];
      }
      if (loop.length < 3) return null;
      if (new Set(loop.map((item) => item.key)).size !== loop.length) {
        return null; // self-touching cap loop
      }
      loops.push(loop);
    }
    if (used.size !== boundary.length) return null;

    // Cap faces: boundary loop reversed (so cap edges oppose the
    // clipped faces' boundary edges), oriented so the cap normal
    // points out of this half — toward the removed side.
    const desired = scale(normal, -sign);
    for (const loop of loops) {
      let cap = [...loop].reverse();
      if (dot(newellNormal(cap.map((item) => item.point)), desired) < 0) {
        cap = [...cap].reverse();
      }
      if (ringArea(cap) <= CLIP_EPS) return null;
      // Convex (collinear points allowed) stays one polygon;
      // non-convex triangulates the cap only.
      const seed = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const u = normalize(cross(seed, normal));
      const v = cross(normal, u);
      const pts2 = cap.map((item) => [dot(item.point, u), dot(item.point, v)]);
      let turnSign = 0;
      let convex = true;
      pts2.forEach((p, i) => {
        const prev = pts2[(i + pts2.length - 1) % pts2.length];
        const next = pts2[(i + 1) % pts2.length];
        const turn = (p[0] - prev[0]) * (next[1] - p[1])
          - (p[1] - prev[1]) * (next[0] - p[0]);
        if (Math.abs(turn) <= CLIP_EPS) return;
        if (turnSign && Math.sign(turn) !== turnSign) convex = false;
        turnSign = Math.sign(turn);
      });
      if (convex) {
        faces.push({ ring: cap, materialId: null, faceTexture: null });
      } else {
        const triangles = triangulateCapLoop(cap, normal);
        if (!triangles) return null;
        faces.push(...triangles.map((ring) => ({
          ring, materialId: null, faceTexture: null,
        })));
      }
    }

    // Materialize: retained original vertices first (in original
    // order, so untouched faces keep their indices whenever no
    // earlier vertex was pruned), then intersection vertices in
    // first-use order. Orphans are pruned.
    const indexByKey = new Map();
    const vertices = [];
    const addVertex = (item) => {
      if (!indexByKey.has(item.key)) {
        indexByKey.set(item.key, vertices.length);
        vertices.push([...item.point]);
      }
      return indexByKey.get(item.key);
    };
    const retained = new Set();
    for (const { ring } of faces) {
      for (const item of ring) if (item.index !== null) retained.add(item.index);
    }
    [...retained].sort((a, b) => a - b).forEach((index) => addVertex(vertexItem(index)));
    const outFaces = faces.map(({ ring }) => ring.map(addVertex));
    const faceMaterials = faces.map(({ materialId }) => materialId);
    const faceTextures = faces.map(
      ({ faceTexture }) => cloneFaceTexture(faceTexture),
    );
    return {
      mesh: { vertices, faces: outFaces, faceMaterials, faceTextures },
      capLoops: loops.length,
    };
  };

  const negative = buildHalf(-1);
  const positive = buildHalf(1);
  if (!negative || !positive) return null;

  // A closed input must yield closed halves whose volumes sum to
  // the original; anything else is a clip failure (CSG fallback).
  if (isWatertight(mesh)) {
    if (!isWatertight(negative.mesh) || !isWatertight(positive.mesh)) {
      return null;
    }
    const original = signedVolume(mesh);
    const sum = signedVolume(negative.mesh) + signedVolume(positive.mesh);
    // 1e-5 relative, not 1e-6: slightly non-planar input faces
    // (vertices perturbed by earlier edits/exports) fan-triangulate
    // differently in the original and the clipped halves, so the
    // volume sum can differ by a few parts per million on a clean
    // clip — Sampson's Box 2 cleave differed by 3.8e-6 absolute
    // (1.05e-6 relative) with both halves watertight, and the
    // rejection dropped into the CSG fallback. Watertightness
    // above remains the strict structural check.
    if (Math.abs(sum - original) > Math.max(1e-9, Math.abs(original) * 1e-5)) {
      return null;
    }
  }
  return {
    negative: negative.mesh,
    positive: positive.mesh,
    capLoops: { negative: negative.capLoops, positive: positive.capLoops },
  };
};

// A huge box covering one half-space of `plane` (sign +1: the
// positive/left side, -1: the negative side), for CSG object
// cleaving: target minus this box keeps the opposite half.
// `extent` must exceed the target's size and its distance from the
// plane so the box swallows the whole half. Faces wind outward.
export const halfSpaceBoxMesh = (plane, sign, extent) => {
  const n = plane.normal;
  // Orthonormal basis (u, v, n) right-handed, so the standard box
  // topology below winds outward.
  const seed = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(seed, n));
  const v = cross(n, u);
  const onPlane = scale(n, plane.w);
  const center = onPlane.map((c, axis) => c + sign * (extent / 2) * n[axis]);
  const corner = (su, sv, sn) => center.map((c, axis) => (
    c + su * (extent / 2) * u[axis]
    + sv * (extent / 2) * v[axis]
    + sn * (extent / 2) * n[axis]
  ));
  return {
    vertices: [
      corner(-1, -1, -1), corner(1, -1, -1), corner(1, 1, -1), corner(-1, 1, -1),
      corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1),
    ],
    faces: [
      [4, 5, 6, 7], [1, 0, 3, 2], [5, 1, 2, 6],
      [0, 4, 7, 3], [7, 6, 2, 3], [0, 1, 5, 4],
    ],
    faceMaterials: [null, null, null, null, null, null],
    faceTextures: [null, null, null, null, null, null],
  };
};
