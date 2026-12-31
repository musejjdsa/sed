// Occlusion-aware picking + click cycling (pure logic, no
// Three.js/DOM, unit-tested). The rule Sampson set: in Solids and
// Rendered panes only directly visible faces/edges/vertices are
// selectable or hoverable — anything occluded by an object surface
// is not pickable. Wireframe panes see through everything, so
// through-selection (and click cycling through the stack of matches
// under one click, nearest first) lives there. three-view.js does
// the raycasts and feeds candidates/depths in here.

// Solids/Rendered occlude; Wireframe does not.
export const occlusionPicking = (renderMode) => renderMode !== 'wireframe';

// A candidate point is visible when no surface sits meaningfully in
// front of it along the camera ray. The epsilon absorbs the
// candidate's own surface (a front vertex/edge/face is hit at its
// own depth) and float noise; it scales a little with distance so
// the ortho camera sitting 100m out doesn't self-occlude.
export const occlusionEpsilon = (depth) => Math.max(0.002, depth * 0.0001);

export const isVisibleDepth = (candidateDepth, occluderDepth) => (
  occluderDepth === null
  || occluderDepth === undefined
  || candidateDepth <= occluderDepth + occlusionEpsilon(candidateDepth)
);

// Order pick candidates for hover/click/cycling: screen distance
// first (the thing nearest the cursor), but candidates within a
// couple of pixels of each other (coincident front/back corners in
// an ortho view) order by depth, nearest to the camera first — so
// the first click grabs what you can see and cycling walks back.
export const orderPickCandidates = (candidates) => [...candidates].sort((a, b) => {
  const bucketA = Math.floor((a.dist ?? 0) / 2);
  const bucketB = Math.floor((b.dist ?? 0) / 2);
  if (bucketA !== bucketB) return bucketA - bucketB;
  const depthA = a.camDist ?? a.distance ?? Infinity;
  const depthB = b.camDist ?? b.distance ?? Infinity;
  if (depthA !== depthB) return depthA - depthB;
  return (a.dist ?? 0) - (b.dist ?? 0);
});

// Face-stack visibility: raycast hits ordered nearest-first. In
// Wireframe every hit is a candidate (front face, back face, the
// box behind…). In Solids/Rendered only the nearest surface is
// visible — everything behind it at that pixel is occluded — with
// one exception: a ghost mask in Solids is drawn translucent
// through its target, so its faces stay visible/pickable behind
// (or in front of) the target surface. Hits carry `ghost` when
// they belong to such a mask. Dedupe by `key` (a polygon face is
// hit once per triangle) keeping the nearest hit per key.
export const visibleFaceHits = (hits, renderMode) => {
  const seen = new Set();
  const deduped = [];
  for (const hit of [...hits].sort((a, b) => a.distance - b.distance)) {
    if (seen.has(hit.key)) continue;
    seen.add(hit.key);
    deduped.push(hit);
  }
  if (!occlusionPicking(renderMode)) return deduped;
  let nearestSolidTaken = false;
  return deduped.filter((hit) => {
    if (hit.ghost) return true;
    if (nearestSolidTaken) return false;
    nearestSolidTaken = true;
    return true;
  });
};

// Click cycling state for one pane: a click that could match
// several elements selects the nearest; clicking again at (nearly)
// the same spot selects the next one behind, wrapping around.
// The cycle only continues while the clicks stay put — moving the
// mouse beyond the threshold, changing mode/pane/render mode, or
// any scene change resets it (the controller calls reset()).
export const CYCLE_MOVE_THRESHOLD_PX = 6;

export class ClickCycle {
  constructor(thresholdPx = CYCLE_MOVE_THRESHOLD_PX) {
    this.thresholdPx = thresholdPx;
    this.state = null; // {x, y, mode, renderMode, keys, index}
  }

  reset() {
    this.state = null;
  }

  // Mouse moved (no button) — wandering off the spot ends the cycle.
  invalidateIfMoved(x, y) {
    if (!this.state) return;
    if (Math.hypot(x - this.state.x, y - this.state.y) > this.thresholdPx) {
      this.reset();
    }
  }

  // Index into `keys` this click should select: the next one if
  // this is a repeat click on the same stack, else the nearest (0).
  nextIndex({ x, y, mode, renderMode, keys }) {
    const s = this.state;
    if (!s || keys.length < 2) return 0;
    const sameSpot = Math.hypot(x - s.x, y - s.y) <= this.thresholdPx;
    const sameStack = s.mode === mode && s.renderMode === renderMode
      && s.keys.length === keys.length
      && s.keys.every((key, i) => key === keys[i]);
    return sameSpot && sameStack ? (s.index + 1) % keys.length : 0;
  }

  // Remember a completed click (press + release without dragging)
  // so the next one at this spot can advance the cycle.
  record({ x, y, mode, renderMode, keys, index }) {
    this.state = { x, y, mode, renderMode, keys: [...keys], index };
  }
}

// Hover/click consistency: the element highlighted under the
// cursor is the element a click there selects. Click candidates
// are recomputed at pointerdown, and if that recomputation comes
// back without the hovered element (visibility cache, camera or
// layout settling between the last hover move and the press),
// the click used to fall through to the object-body fallback and
// select the whole object in an element mode. When the hovered
// element is still under the click (same mode, near the hover
// spot) and missing from the fresh stack, it heads the stack.
// When it is present, the fresh order stands, so click cycling
// through a Wireframe stack still walks front -> back.
export const HOVER_CLICK_TOLERANCE_PX = 12;

// Ctrl+Click (Cmd+Click on macOS) ignores groups: it selects the
// first item beneath the pointer itself — the object/reference in
// Object mode, the element's owner object in element modes —
// however deeply nested, instead of promoting the hit to its
// top-level group. Ctrl+Shift+Click is the additive form (the
// controller mirrors Shift add/toggle semantics on the drilled
// item). The outliner is unaffected; it already selects any node.
export const isGroupDrillModifier = (event) => Boolean(
  event?.ctrlKey || event?.metaKey,
);

// Node a viewport click on `hit` selects: the hit node itself
// when drilling, else its top-level ancestor (`rootId`, computed
// by the caller from the scene hierarchy; defaults to the hit).
export const pickTargetNodeId = (hit, { drill = false, rootId = null } = {}) => {
  if (!hit?.nodeId) return null;
  return drill ? hit.nodeId : (rootId ?? hit.nodeId);
};

// Hover preview for a pick: what a click there would select.
// Element hits already name the drilled element, so they pass
// through. A whole-item hit (Object mode, or an object body in an
// element mode) previews the top-level group normally and the
// drilled item itself while Ctrl/Cmd is held — `groupHover`
// tells the view to outline every descendant of the group.
export const hoverHitForPick = (hit, { drill = false, rootId = null } = {}) => {
  if (!hit) return null;
  if (hit.kind !== 'object' || !rootId || rootId === hit.nodeId) {
    return { ...hit, drilled: false, groupHover: false };
  }
  return drill
    ? { ...hit, drilled: true, groupHover: false }
    : { ...hit, nodeId: rootId, drilled: false, groupHover: true };
};

export const mergeHoverCandidate = (candidates, hover, click) => {
  if (!hover?.candidate || hover.mode !== click.mode) return candidates;
  if (hover.candidate.kind !== click.mode) return candidates;
  if (Math.hypot(click.x - hover.x, click.y - hover.y)
    > HOVER_CLICK_TOLERANCE_PX) return candidates;
  if (candidates.some((candidate) => candidate.key === hover.key)) {
    return candidates;
  }
  return [{ ...hover.candidate, key: hover.key }, ...candidates];
};
