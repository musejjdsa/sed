// Pointer + keyboard interaction for ONE view pane: view navigation
// (pan/zoom/orbit), picking per edit mode, and dragging objects /
// vertices / edges with optional grid snapping. Each of the four panes
// gets its own Controller bound to its own camera rig; hooks let the app
// track the active pane (only the active pane's controller answers the
// keyboard, and view keys 1–6 retarget that pane). All scene changes go
// through the store so undo history and component re-renders stay
// consistent.

import * as THREE from 'three';
import { VIEW_DEFS } from '../view/cameras.js';
import { snapInPlane } from '../model/operations.js';
import {
  parentOf, translateNodeWorld, worldPosition, moveTargetsWorld,
  elementKindPlural,
} from '../model/scene-model.js';
import { normalizeRect, isMarqueeDrag } from '../view/marquee.js';
import {
  cleavePlaneFromLine, nearestVertexSnap, snapCleaveEndpoint,
  snapEdgeParameter,
} from '../model/cleave.js';
import { ClickCycle, mergeHoverCandidate } from '../view/picking.js';
import { hideCleaveOverlay, showCleaveOverlay } from '../view/cleave-overlay.js';
import { elementKey } from './store.js';

const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
const fmtVec = ([x, y, z]) => `(${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`;

export const MODE_HINTS = {
  object: 'Object mode — C cleave',
  vertex: 'Vertex mode — active object only',
  edge: 'Edge mode',
  face: 'Face mode — S split · X extrude · C cleave',
};

export class Controller {
  constructor(viewportEl, store, rig, view, hooks = {}) {
    this.el = viewportEl;
    this.store = store;
    this.rig = rig;
    this.view = view;
    // { onActivate, isActive, setView } — supplied by modeler-app; the
    // defaults keep a lone controller working standalone.
    this.hooks = hooks;
    this.drag = null;
    this.spaceDown = false;
    // Click cycling (Wireframe stacks): repeat clicks at one spot
    // walk the candidate stack nearest-first. Scene/mode changes
    // reset it; mouse wandering off the spot resets it too.
    this.pickCycle = new ClickCycle();
    // Last hovered element candidate {candidate, key, x, y, mode}.
    // A click at that spot selects that element even if the
    // pointerdown recomputation misses it (picking.js).
    this.hoverCandidate = null;
    // Marquee rubber-band overlay (accent border, translucent fill).
    this.marqueeEl = document.createElement('div');
    this.marqueeEl.className = 'marquee-rect';
    this.marqueeEl.hidden = true;
    viewportEl.append(this.marqueeEl);
    // Cleave overlay (SVG so lines run at any angle): Object mode
    // drags a solid cut line with endpoint markers; Face mode is
    // two-point — a hollow ghost vertex rides the nearest visible
    // edge, the placed first vertex is solid, and a dotted line
    // joins placed -> ghost.
    const svgNs = 'http://www.w3.org/2000/svg';
    this.cleaveEl = document.createElementNS(svgNs, 'svg');
    this.cleaveEl.setAttribute('class', 'cleave-overlay');
    this.cleaveLineEl = document.createElementNS(svgNs, 'line');
    this.cleaveLineEl.setAttribute('class', 'cleave-line');
    this.cleavePointEls = [0, 1].map(() => {
      const circle = document.createElementNS(svgNs, 'circle');
      circle.setAttribute('class', 'cleave-point');
      circle.setAttribute('r', '4');
      return circle;
    });
    this.cleaveGhost = null; // current face-cleave ghost candidate
    this.cleavePointer = null; // last pane pixel while face cleave armed
    this.cleaveEl.append(this.cleaveLineEl, ...this.cleavePointEls);
    hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls);
    viewportEl.append(this.cleaveEl);
    // Crosshair cursor in every pane while cleave is armed.
    store.addEventListener('change', ({ detail }) => {
      if (detail.kind === 'scene' || detail.kind === 'mode') {
        this.pickCycle.reset();
        this.hoverCandidate = null;
      }
      // Any scene/selection/mode/history change (undo and redo
      // included) invalidates drawn cleave markers. The store
      // disarms an armed cleave on scene/selection changes, and
      // completion/cancel disarm too, so a disarmed tool must
      // never leave ghost/placed/dotted overlay behind.
      if (['scene', 'selection', 'mode', 'history'].includes(detail.kind)
        && !store.cleaveArmed) {
        this.clearCleaveOverlay();
      }
      if (detail.kind === 'cleave') {
        this.el.style.cursor = store.cleaveArmed ? 'crosshair' : 'default';
        if (!store.cleaveArmed) {
          this.clearCleaveOverlay();
        } else if (store.mode === 'face') {
          // Show the placed marker in every pane; the pane under
          // the mouse adds the ghost on its next move/click.
          this.renderFaceCleaveOverlay(null);
        }
      }
    });

    viewportEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    viewportEl.addEventListener('pointermove', (e) => this.onPointerMove(e));
    viewportEl.addEventListener('pointerup', (e) => this.onPointerUp(e));
    viewportEl.addEventListener('pointercancel', () => {
      this.drag = null;
      this.marqueeEl.hidden = true;
      if (store.cleaveArmed && store.mode === 'face') {
        this.renderFaceCleaveOverlay(null);
      } else this.clearCleaveOverlay();
    });
    viewportEl.addEventListener('pointerleave', () => {
      if (this.drag) return;
      this.hoverCandidate = null;
      this.view.setHover(null);
      if (store.cleaveArmed && store.mode === 'face') {
        this.cleaveGhost = null;
        this.cleavePointer = null;
        this.renderFaceCleaveOverlay(null); // placed marker stays
      }
    });
    viewportEl.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    viewportEl.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
      if (e.key === 'Shift' && this.cleavePointer) {
        this.cleavePointer.shiftKey = false;
        this.refreshFaceCleaveOverlay();
      }
    });
    // Losing focus mid-Space-drag must not leave pan stuck on.
    window.addEventListener('blur', () => { this.spaceDown = false; });
  }

  // Remove every cleave marker (ghost, placed, dotted/solid
  // line) and forget the ghost candidate/pointer. Called on
  // completion, cancel/Escape, undo/redo and any scene,
  // selection or mode change that disarms the tool.
  clearCleaveOverlay() {
    hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls);
    this.cleaveGhost = null;
    this.cleavePointer = null;
  }

  // --- navigation ---------------------------------------------------------------
  onWheel(event) {
    this.hooks.onActivate?.();
    this.pickCycle.reset(); // camera moved: the stack changed
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0015);
    this.rig.zoom(factor, this.view.ndcFromEvent(event));
    this.view.rebuildGrid();
    this.view.rebuildOverlay();
    this.view.requestRender();
    this.refreshFaceCleaveOverlay();
  }

  frame() {
    this.rig.frame(this.view.sceneBounds());
    this.view.rebuildGrid();
    this.view.requestRender();
  }

  // --- picking --------------------------------------------------------------------
  // Ordered element candidates under the cursor for the current
  // edit mode, nearest first — the stack click cycling walks.
  // Occlusion is already applied by the view: Solids/Rendered
  // stacks hold only directly visible elements (usually one),
  // Wireframe stacks hold everything under the click (front face,
  // back face, …). Empty in Object mode (no element cycling there;
  // object clicks keep nearest/ghost-mask precedence).
  elementCandidatesAt(event) {
    const ndc = this.view.ndcFromEvent(event);
    const { mode } = this.store;
    if (mode === 'vertex') {
      return this.view.pickVertexCandidates(ndc.px, ndc.py).map((hit) => ({
        kind: 'vertex', nodeId: hit.nodeId, index: hit.index, point: hit.point,
      }));
    }
    if (mode === 'edge') {
      return this.view.pickEdgeCandidates(ndc.px, ndc.py).map((hit) => ({
        kind: 'edge', nodeId: hit.nodeId, a: hit.a, b: hit.b, point: hit.point,
      }));
    }
    if (mode === 'face') {
      // Edge-on faces (ortho panes) project to a sliver the raycast
      // misses; within a few pixels they head the stack, then the
      // raycast faces follow — so a second click at the top edge
      // of a cube cycles from the top face to the front face.
      const edgeOn = this.rig.isOrtho
        ? this.view.pickEdgeOnFaceCandidates(ndc.px, ndc.py)
        : [];
      const seen = new Set(edgeOn.map((hit) => elementKey({
        kind: 'face', nodeId: hit.nodeId, index: hit.faceIndex,
      })));
      const raycast = this.view.pickFaceCandidates(ndc)
        .filter((hit) => !seen.has(elementKey({
          kind: 'face', nodeId: hit.nodeId, index: hit.faceIndex,
        })));
      return [
        ...edgeOn.map((hit) => ({
          kind: 'face',
          nodeId: hit.nodeId,
          index: hit.faceIndex,
          point: hit.point,
          edgeOn: true,
        })),
        ...raycast.map((hit) => ({
          kind: 'face', nodeId: hit.nodeId, index: hit.faceIndex, point: hit.point,
        })),
      ];
    }
    return [];
  }

  // What is under the cursor, interpreted for the current edit
  // mode: the nearest element candidate, else the object/reference
  // hit (Object mode selection, or the body click that makes an
  // object active in an element mode).
  pickAt(event, candidates = null) {
    const [candidate] = candidates ?? this.elementCandidatesAt(event);
    if (candidate) return candidate;
    const ndc = this.view.ndcFromEvent(event);
    const { mode } = this.store;
    const faceHit = this.view.pickFace(ndc);
    // Reference planes are pickable in Object mode only; in the
    // element modes clicks pass through them to the model. Precedence
    // follows the plane's depth setting: 'front' planes win the click
    // (they overlay the model), 'behind' planes yield to any model
    // hit, 'normal' planes compete by distance.
    if (mode === 'object') {
      const refHit = this.view.pickReference(ndc);
      if (refHit && (!faceHit || refHit.depth === 'front'
        || (refHit.depth === 'normal'
          && refHit.distance < faceHit.point.distanceTo(this.rig.camera.position)))) {
        return { kind: 'object', nodeId: refHit.nodeId, index: -1, point: refHit.point };
      }
    }
    if (faceHit) {
      // faceIndex -1 is mask-cavity surface in a Rendered pane: it
      // belongs to the target object but is not an editable face.
      return {
        kind: mode === 'face' && faceHit.faceIndex >= 0 ? 'face' : 'object',
        nodeId: faceHit.nodeId,
        index: faceHit.faceIndex,
        point: faceHit.point,
      };
    }
    return null;
  }

  // Does a remembered hover element still exist in the scene?
  elementExists(element) {
    const node = this.store.scene.nodes[element?.nodeId];
    if (!node || node.kind !== 'object') return false;
    if (element.kind === 'vertex') return element.index < node.mesh.vertices.length;
    if (element.kind === 'face') return Boolean(node.mesh.faces[element.index]);
    if (element.kind === 'edge') {
      return element.a < node.mesh.vertices.length
        && element.b < node.mesh.vertices.length;
    }
    return false;
  }

  // Node ids that should actually translate for a drag: unique,
  // existing, and without descendants of other dragged nodes (a group
  // plus one of its children would move the child twice).
  draggableIds(ids) {
    // Locked reference planes never drag (even selected via outliner).
    const unique = [...new Set(ids)].filter((id) => {
      const node = this.store.scene.nodes[id];
      return node && !(node.kind === 'reference' && node.locked);
    });
    const isDescendantOf = (id, ancestor) => {
      let parent = parentOf(this.store.scene, id);
      while (parent) {
        if (parent === ancestor) return true;
        parent = parentOf(this.store.scene, parent);
      }
      return false;
    };
    return unique.filter(
      (id) => !unique.some((other) => other !== id && isDescendantOf(id, other)),
    );
  }

  // --- cleave drag ----------------------------------------------------------------
  // World point in this pane's view plane for a pane pixel (depth =
  // the camera centre's, which the cleave plane ignores anyway —
  // it contains the view direction).
  viewPlanePoint(px, py) {
    const scale = this.rig.metresPerPixel(this.view.height);
    const delta = new THREE.Vector3(...this.rig.def.u)
      .multiplyScalar((px - this.view.width / 2) * scale)
      .addScaledVector(
        new THREE.Vector3(...this.rig.def.v),
        (this.view.height / 2 - py) * scale,
      );
    return this.rig.center.clone().add(delta).toArray();
  }

  // Projected vertices of every pickable object, for Shift snap.
  // Occlusion-consistent: Solids/Rendered snap only to directly
  // visible vertices; Wireframe snaps through.
  cleaveSnapCandidates() {
    const candidates = [];
    for (const nodeId of this.view.pickableObjectIds()) {
      for (const point of this.view.worldVertices(nodeId)) {
        if (!this.view.isPointVisible(point, nodeId)) continue;
        const screen = this.view.project(point);
        candidates.push({ x: screen.x, y: screen.y, world: point.toArray() });
      }
    }
    return candidates;
  }

  // Snapped world endpoints of the current cleave drag. Both ends
  // re-snap on every move, so pressing/releasing Shift mid-drag
  // switches the whole line between vertex snap and grid snap.
  cleaveEndpoints(shiftKey) {
    const { drag, store } = this;
    const candidates = shiftKey ? this.cleaveSnapCandidates() : [];
    const snap = (px, py) => snapCleaveEndpoint(this.viewPlanePoint(px, py), {
      axes: [this.rig.def.uAxis, this.rig.def.vAxis],
      cell: store.grid.cell,
      gridSnap: store.grid.snap,
      shiftKey,
      candidate: nearestVertexSnap(px, py, candidates),
    });
    return [
      snap(drag.startPx, drag.startPy),
      snap(drag.px, drag.py),
    ];
  }

  updateCleaveOverlay(shiftKey) {
    const points = this.cleaveEndpoints(shiftKey).map((world) => (
      this.view.project(new THREE.Vector3(...world))
    ));
    showCleaveOverlay(this.cleaveEl);
    this.cleaveLineEl.style.display = '';
    this.cleaveLineEl.setAttribute('class', 'cleave-line');
    this.cleavePointEls.forEach((el) => {
      el.style.display = '';
      el.setAttribute('class', 'cleave-point');
      el.setAttribute('r', '4');
    });
    this.cleaveLineEl.setAttribute('x1', points[0].x);
    this.cleaveLineEl.setAttribute('y1', points[0].y);
    this.cleaveLineEl.setAttribute('x2', points[1].x);
    this.cleaveLineEl.setAttribute('y2', points[1].y);
    points.forEach((point, i) => {
      this.cleavePointEls[i].setAttribute('cx', point.x);
      this.cleavePointEls[i].setAttribute('cy', point.y);
    });
  }

  // --- two-point face cleave ------------------------------------------------------
  // Ghost candidate under the cursor: nearest visible edge point
  // of the armed face (view does occlusion), snapped along the
  // edge — grid increments, or Shift to an existing corner.
  faceCleaveGhost(px, py, shiftKey) {
    const { store } = this;
    const target = store.cleaveFaceTarget;
    if (!target) return null;
    const hit = this.view.faceCleavePoint(px, py, target.nodeId, target.index);
    if (!hit) return null;
    const t = snapEdgeParameter({
      a: hit.worldA.toArray(),
      b: hit.worldB.toArray(),
      t: hit.t,
      px,
      py,
      ax: hit.ax,
      ay: hit.ay,
      bx: hit.bx,
      by: hit.by,
      axes: this.rig.isOrtho ? [this.rig.def.uAxis, this.rig.def.vAxis] : null,
      cell: store.grid.cell,
      gridSnap: store.grid.snap,
      shiftKey,
    });
    const world = hit.worldA.clone().lerp(hit.worldB, t);
    const screen = this.view.project(world);
    return {
      a: hit.a, b: hit.b, t, x: screen.x, y: screen.y, world,
    };
  }

  // Screen position of the placed first point in this pane, or
  // null when none is placed / it projects behind the camera.
  placedCleaveScreen() {
    const { store } = this;
    if (!store.cleavePoint || !store.cleaveFaceTarget) return null;
    const verts = this.view.worldVertices(store.cleaveFaceTarget.nodeId);
    const { a, b, t } = store.cleavePoint;
    if (!verts[a] || !verts[b]) return null;
    const world = verts[a].clone().lerp(verts[b], t);
    // The placed marker obeys the same occlusion rule as the
    // ghost: hidden in panes where its edge is behind the object.
    if (!this.view.isPointVisible(world, store.cleaveFaceTarget.nodeId)) {
      return null;
    }
    const screen = this.view.project(world);
    return screen.behind ? null : screen;
  }

  // Draw ghost (hollow) and/or placed (solid) markers, with the
  // dotted chord between them once the first point is placed.
  renderFaceCleaveOverlay(ghost) {
    const placed = this.placedCleaveScreen();
    const [placedEl, ghostEl] = this.cleavePointEls;
    if (!placed && !ghost) {
      hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls);
      return;
    }
    showCleaveOverlay(this.cleaveEl);
    const show = (el, point, className, r) => {
      el.style.display = point ? '' : 'none';
      if (!point) return;
      el.setAttribute('class', className);
      el.setAttribute('r', String(r));
      el.setAttribute('cx', point.x);
      el.setAttribute('cy', point.y);
    };
    show(placedEl, placed, 'cleave-point cleave-placed', 4);
    show(ghostEl, ghost, 'cleave-point cleave-ghost', 5);
    if (placed && ghost) {
      this.cleaveLineEl.style.display = '';
      this.cleaveLineEl.setAttribute('class', 'cleave-line cleave-dotted');
      this.cleaveLineEl.setAttribute('x1', placed.x);
      this.cleaveLineEl.setAttribute('y1', placed.y);
      this.cleaveLineEl.setAttribute('x2', ghost.x);
      this.cleaveLineEl.setAttribute('y2', ghost.y);
    } else {
      this.cleaveLineEl.style.display = 'none';
    }
  }

  // Recompute the ghost after the camera moves (pan/orbit/zoom)
  // so it stays glued to its edge under the stationary cursor.
  refreshFaceCleaveOverlay() {
    const { store } = this;
    if (!store.cleaveArmed || store.mode !== 'face') return;
    if (!this.cleavePointer) {
      this.renderFaceCleaveOverlay(null);
      return;
    }
    const { px, py, shiftKey } = this.cleavePointer;
    this.cleaveGhost = this.faceCleaveGhost(px, py, shiftKey);
    this.renderFaceCleaveOverlay(this.cleaveGhost);
  }

  onPointerDown(event) {
    this.hooks.onActivate?.();
    this.el.setPointerCapture(event.pointerId);
    if (event.button === 2 && this.store.cleaveArmed) {
      this.store.disarmCleave();
      this.store.setStatus('Cleave cancelled');
      return;
    }
    const navigate = event.button === 1 || event.button === 2
      || (event.button === 0 && (this.spaceDown || event.altKey));
    if (navigate) {
      this.pickCycle.reset(); // camera is about to move
      this.drag = {
        type: this.rig.isOrtho ? 'pan' : 'orbit',
        lastX: event.clientX,
        lastY: event.clientY,
      };
      return;
    }
    if (event.button !== 0) return;

    // Cleave armed: clicks belong to the tool, not selection/move.
    // Face mode is two-point and works in every pane (the ghost
    // rides the nearest visible edge, Perspective included);
    // Object mode drags JED's cut line and needs an ortho pane
    // (grid aligned to the view), refusing in Perspective while
    // staying armed. Escape / right-click cancels.
    if (this.store.cleaveArmed) {
      const { px, py } = this.view.ndcFromEvent(event);
      if (this.store.mode === 'face') {
        this.cleavePointer = { px, py, shiftKey: event.shiftKey };
        this.cleaveGhost = this.faceCleaveGhost(px, py, event.shiftKey);
        if (!this.cleaveGhost) {
          this.store.setStatus('Cleave: no visible edge of the face here');
          this.renderFaceCleaveOverlay(null);
          return;
        }
        this.store.placeFaceCleavePoint(this.cleaveGhost);
        // After placing, ghost + dotted line show from the placed
        // point; after a split the tool disarms and hides; after
        // a refusal the first point stays and the ghost remains.
        if (this.store.cleaveArmed) {
          this.renderFaceCleaveOverlay(this.cleaveGhost);
        } else {
          // Split completed: no marker may outlive the tool.
          this.clearCleaveOverlay();
        }
        return;
      }
      if (!this.rig.isOrtho) {
        this.store.setStatus('Cleave needs an orthographic view');
        return;
      }
      this.drag = {
        type: 'cleave', startPx: px, startPy: py, px, py,
      };
      this.updateCleaveOverlay(event.shiftKey);
      return;
    }

    const { store } = this;
    // Click cycling: element candidates form a stack (Wireframe
    // through-selection; Solids/Rendered visible-only). A repeat
    // click at the same spot picks the next element behind the
    // last one, wrapping; Shift-click cycles too, adding the
    // cycled element to the selection instead of replacing it.
    const { px, py } = this.view.ndcFromEvent(event);
    const fresh = this.elementCandidatesAt(event)
      .map((candidate) => ({ ...candidate, key: elementKey(candidate) }));
    // The highlighted hover element is what this click selects:
    // if the recomputation lost it, it heads the stack instead of
    // falling through to the object-body fallback below.
    const hover = this.hoverCandidate
      && this.elementExists(this.hoverCandidate.candidate)
      ? this.hoverCandidate : null;
    const candidates = mergeHoverCandidate(fresh, hover, {
      x: px, y: py, mode: store.mode,
    });
    const cycleKeys = candidates.map((candidate) => candidate.key);
    const cycleIndex = this.pickCycle.nextIndex({
      x: px,
      y: py,
      mode: store.mode,
      renderMode: this.view.renderMode,
      keys: cycleKeys,
    });
    const hit = candidates[cycleIndex] ?? this.pickAt(event, candidates);
    const elementKind = { vertex: 'vertex', edge: 'edge', face: 'face' }[store.mode];
    const elementHit = hit && elementKind && hit.kind === elementKind ? hit : null;
    const cycle = elementHit
      ? {
        x: px,
        y: py,
        mode: store.mode,
        renderMode: this.view.renderMode,
        keys: cycleKeys,
        index: cycleIndex,
      }
      : null;
    if (!elementHit) this.pickCycle.reset();

    // No element under the cursor (empty space, or an object body in
    // an element mode): a left-drag is a marquee sweep; a plain
    // click keeps the old behavior (clear, or select the object
    // body to make it active) on pointer-up. Object mode drags the
    // object itself, so only empty space marquees there.
    if (!elementHit && !(store.mode === 'object' && hit)) {
      const { px, py } = this.view.ndcFromEvent(event);
      this.drag = {
        type: 'marquee',
        startPx: px,
        startPy: py,
        rect: normalizeRect(px, py, px, py),
        active: false,
        shiftKey: event.shiftKey,
        hit,
      };
      return;
    }

    // Apply selection for this press, then set up the potential drag.
    // Shift semantics: Shift+drag adds the element/object to the
    // selection (if not already there) and drags the whole set
    // together. Shift-click (press + release without moving) on an
    // already-selected item toggles it off — deferred to pointer-up,
    // because toggling off at pointer-down would leave nothing to
    // drag. Plain press on an already-selected element likewise
    // keeps the set for the drag and collapses to just it on a
    // click without movement.
    let dragTarget = null;
    let pendingToggleOff = null;
    let pendingToggleOffElement = null;
    let pendingCollapse = null;
    if (elementHit) {
      const element = elementHit.kind === 'edge'
        ? { kind: 'edge', nodeId: elementHit.nodeId, a: elementHit.a, b: elementHit.b }
        : { kind: elementHit.kind, nodeId: elementHit.nodeId, index: elementHit.index };
      if (event.shiftKey) {
        if (store.isElementSelected(element)) pendingToggleOffElement = element;
        else store.selectElements([element], { additive: true });
      } else if (store.isElementSelected(element)) {
        pendingCollapse = element;
      } else {
        store.selectElements([element]);
      }
      // Dragging any selected vertex/edge/face moves the whole set
      // (deduped shared vertices move once).
      dragTarget = {
        type: 'vertices',
        targets: store.elementTargets(),
        anchor: elementHit.point,
      };
    } else {
      // Object mode: work with the top-level ancestor so groups
      // move as a unit.
      const rootId = store.rootAncestorOf(hit.nodeId);
      if (event.shiftKey) {
        if (store.selection.nodes.includes(rootId)) {
          pendingToggleOff = rootId; // toggle only if this stays a click
          store.addNodeToSelection(rootId);
        } else {
          store.addNodeToSelection(rootId);
        }
        dragTarget = {
          type: 'nodes',
          ids: this.draggableIds(store.selection.nodes),
          anchor: hit.point,
        };
      } else if (store.isInSelection(hit.nodeId)) {
        dragTarget = {
          type: 'nodes',
          ids: this.draggableIds(store.selection.nodes),
          anchor: hit.point,
        };
      } else {
        store.selectNodes([rootId]);
        dragTarget = { type: 'nodes', ids: [rootId], anchor: hit.point };
      }
    }

    // Never start a drag with nothing to drag.
    if ((dragTarget.type === 'nodes' && !dragTarget.ids.length)
      || (dragTarget.type === 'vertices' && !dragTarget.targets.length)) {
      this.drag = null;
      return;
    }

    // Node drags snap by the node's own origin, not the clicked point.
    if (dragTarget.type === 'nodes' && dragTarget.ids.length) {
      dragTarget.anchor = new THREE.Vector3(
        ...worldPosition(store.scene, dragTarget.ids[0]),
      );
    }
    this.drag = {
      ...dragTarget,
      cycle,
      pendingToggleOff,
      pendingToggleOffElement,
      pendingCollapse,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      historyBegun: false,
      appliedDelta: new THREE.Vector3(),
      anchorStart: dragTarget.anchor.clone(),
      nodeStarts: dragTarget.type === 'nodes'
        ? new Map(dragTarget.ids.map((id) => [id, worldPosition(store.scene, id)]))
        : null,
      // Perspective dragging happens on a plane through the anchor.
      dragPlane: this.rig.isOrtho ? null : this.perspectiveDragPlane(dragTarget),
      planeStart: null,
    };
    if (this.drag.dragPlane) {
      this.drag.planeStart = this.rayPlanePoint(event, this.drag.dragPlane);
    }
  }

  // Object drags in perspective stay on the horizontal plane through the
  // object; vertex/edge drags use a camera-facing plane through the point.
  perspectiveDragPlane(target) {
    if (target.type === 'nodes') {
      return new THREE.Plane(new THREE.Vector3(0, 1, 0), -target.anchor.y);
    }
    const normal = new THREE.Vector3();
    this.rig.camera.getWorldDirection(normal);
    return new THREE.Plane().setFromNormalAndCoplanarPoint(normal, target.anchor);
  }

  rayPlanePoint(event, plane) {
    const ndc = this.view.ndcFromEvent(event);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.rig.camera);
    return raycaster.ray.intersectPlane(plane, new THREE.Vector3());
  }

  // World delta for the current drag, with snapping applied to the anchor.
  dragDelta(event) {
    const { store, rig, drag } = this;
    let delta;
    if (rig.isOrtho) {
      delta = rig.screenDeltaToWorld(
        event.clientX - drag.startX, event.clientY - drag.startY, this.view.height,
      );
    } else {
      const point = this.rayPlanePoint(event, drag.dragPlane);
      if (!point || !drag.planeStart) return null;
      delta = point.sub(drag.planeStart);
    }
    if (store.grid.snap) {
      const anchor = drag.anchorStart.clone().add(delta);
      if (rig.isOrtho) {
        const snapped = snapInPlane(
          anchor.toArray(), [rig.def.uAxis, rig.def.vAxis], store.grid.cell,
        );
        delta = new THREE.Vector3(...snapped).sub(drag.anchorStart);
      } else if (drag.type === 'nodes') {
        const snapped = snapInPlane(anchor.toArray(), [0, 2], store.grid.cell);
        delta = new THREE.Vector3(...snapped).sub(drag.anchorStart);
        delta.y = 0;
      }
    }
    return delta;
  }

  onPointerMove(event) {
    const { drag, store } = this;
    if (!drag) {
      if (store.cleaveArmed) {
        this.el.style.cursor = 'crosshair';
        if (store.mode === 'face') {
          const { px, py } = this.view.ndcFromEvent(event);
          this.cleavePointer = { px, py, shiftKey: event.shiftKey };
          this.cleaveGhost = this.faceCleaveGhost(px, py, event.shiftKey);
          this.renderFaceCleaveOverlay(this.cleaveGhost);
        }
        return;
      }
      // Hover highlight. Wandering off the click spot ends any
      // click cycle in progress.
      const { px, py } = this.view.ndcFromEvent(event);
      this.pickCycle.invalidateIfMoved(px, py);
      const hit = this.pickAt(event);
      this.hoverCandidate = hit && hit.kind !== 'object'
        ? {
          candidate: hit, key: elementKey(hit), x: px, y: py, mode: store.mode,
        }
        : null;
      this.view.setHover(hit && hit.kind !== 'object' ? hit : null);
      this.el.style.cursor = hit ? 'grab' : 'default';
      return;
    }
    if (drag.type === 'cleave') {
      const { px, py } = this.view.ndcFromEvent(event);
      drag.px = px;
      drag.py = py;
      this.updateCleaveOverlay(event.shiftKey);
      return;
    }
    if (drag.type === 'marquee') {
      const { px, py } = this.view.ndcFromEvent(event);
      drag.rect = normalizeRect(drag.startPx, drag.startPy, px, py);
      drag.active = isMarqueeDrag(drag.rect);
      if (drag.active && this.view.hover) this.view.setHover(null);
      this.marqueeEl.hidden = !drag.active;
      if (drag.active) {
        this.marqueeEl.style.left = `${drag.rect.x0}px`;
        this.marqueeEl.style.top = `${drag.rect.y0}px`;
        this.marqueeEl.style.width = `${drag.rect.x1 - drag.rect.x0}px`;
        this.marqueeEl.style.height = `${drag.rect.y1 - drag.rect.y0}px`;
      }
      return;
    }
    if (drag.type === 'pan') {
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      this.rig.pan(dx, dy, this.view.height);
      this.view.rebuildGrid();
      this.view.requestRender();
      this.refreshFaceCleaveOverlay();
      return;
    }
    if (drag.type === 'orbit') {
      this.rig.orbit(event.clientX - drag.lastX, event.clientY - drag.lastY);
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      this.view.requestRender();
      this.refreshFaceCleaveOverlay();
      return;
    }

    // Editing drag (nodes or vertices).
    if (!drag.moved
      && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) return;
    const delta = this.dragDelta(event);
    if (!delta) return;
    if (!drag.historyBegun) {
      store.beginHistory();
      drag.historyBegun = true;
      drag.moved = true;
    }
    const step = delta.clone().sub(drag.appliedDelta);
    drag.appliedDelta = delta;
    if (drag.type === 'nodes') {
      store.mutateTransient((scene) => {
        for (const id of drag.ids) translateNodeWorld(scene, id, step.toArray());
      });
      const [first] = drag.ids;
      if (first && store.scene.nodes[first]) {
        const pos = worldPosition(store.scene, first);
        const extra = drag.ids.length > 1 ? ` +${drag.ids.length - 1} more` : '';
        store.setStatus(
          `${store.scene.nodes[first].name}${extra} at ${fmtVec(pos)} `
          + `(Δ ${fmt(delta.x)}, ${fmt(delta.y)}, ${fmt(delta.z)})`,
        );
      }
    } else {
      // Whole element set moves as a unit (deduped targets, each
      // converted through its node's world matrix in the model).
      store.mutateTransient((scene) => {
        moveTargetsWorld(scene, drag.targets, step.toArray());
      });
      const anchorNow = drag.anchorStart.clone().add(delta);
      const count = store.selection.elements.length;
      const kind = store.selection.elements[0]?.kind ?? 'vertex';
      const what = count === 1
        ? kind[0].toUpperCase() + kind.slice(1)
        : `${count} ${elementKindPlural(kind)}`;
      store.setStatus(
        `${what} at ${fmtVec(anchorNow.toArray())} `
        + `(Δ ${fmt(delta.x)}, ${fmt(delta.y)}, ${fmt(delta.z)})`,
      );
    }
    this.view.rebuild();
  }

  onPointerUp(event) {
    const { drag, store } = this;
    if (drag?.type === 'cleave') {
      this.clearCleaveOverlay();
      const lengthPx = Math.hypot(drag.px - drag.startPx, drag.py - drag.startPy);
      if (lengthPx < 4) {
        store.disarmCleave();
        store.setStatus('Cleave cancelled');
      } else {
        const [a, b] = this.cleaveEndpoints(event?.shiftKey);
        const outDir = new THREE.Vector3(...this.rig.def.u)
          .cross(new THREE.Vector3(...this.rig.def.v)).toArray();
        store.cleaveWithPlane(cleavePlaneFromLine(a, b, outDir));
      }
      this.drag = null;
      return;
    }
    if (drag?.type === 'marquee') {
      this.marqueeEl.hidden = true;
      if (drag.active) {
        const result = this.view.marqueeSelect(drag.rect, store.mode);
        if (result.nodeIds) {
          result.nodeIds = [...new Set(
            result.nodeIds.map((id) => store.rootAncestorOf(id)),
          )];
        }
        const count = store.applyMarquee(result, { additive: drag.shiftKey });
        const nouns = {
          vertex: ['vertex', 'vertices'],
          edge: ['edge', 'edges'],
          face: ['face', 'faces'],
        }[store.mode] ?? ['item', 'items'];
        store.setStatus(count
          ? `Selected ${count} ${nouns[count === 1 ? 0 : 1]}`
          : 'Nothing selected');
      } else if (drag.hit) {
        // Plain click on an object body in an element mode: select
        // it (makes it the active object in Vertex mode) — and say
        // so, so it never looks like an element click that
        // silently became an object selection.
        const rootId = store.rootAncestorOf(drag.hit.nodeId);
        if (drag.shiftKey) store.addNodeToSelection(rootId);
        else store.selectNodes([rootId]);
        const name = store.scene.nodes[rootId]?.name ?? 'Object';
        store.setStatus(
          `${name} selected — click ${store.mode === 'edge' ? 'an' : 'a'} ${store.mode} to select it`,
        );
      } else if (!drag.shiftKey) {
        store.clearSelection();
      }
      this.drag = null;
      return;
    }
    // Deferred click semantics (see onPointerDown): a press that
    // never became a drag toggles/collapses the selection.
    if (drag?.pendingToggleOff && !drag.moved) {
      store.toggleNode(drag.pendingToggleOff);
    }
    if (drag?.pendingToggleOffElement && !drag.moved) {
      store.toggleElement(drag.pendingToggleOffElement);
    }
    if (drag?.pendingCollapse && !drag.moved) {
      store.selectElements([drag.pendingCollapse]);
    }
    // A click (not a drag) on an element stack arms the next
    // same-spot click to cycle to the element behind.
    if (drag?.cycle && !drag.moved) this.pickCycle.record(drag.cycle);
    else if (drag?.moved) this.pickCycle.reset();
    if (drag?.moved) store.setStatus(MODE_HINTS[store.mode]);
    this.drag = null;
  }

  // --- keyboard -------------------------------------------------------------------
  onKeyDown(event) {
    // Four controllers listen on window; only the active pane's acts.
    if (this.hooks.isActive && !this.hooks.isActive()) return;
    // Typing in a field / using a drop-down must not trigger app
    // shortcuts. The custom controls keep their editable surface in
    // shadow DOM, so inspect the composed path for the host elements
    // (event.target alone is retargeted to the host).
    const inField = event.composedPath().some((el) => el instanceof HTMLElement
      && (el.tagName === 'SED-INPUT' || el.tagName === 'SED-SELECT'
        || el instanceof HTMLInputElement || el instanceof HTMLSelectElement
        || el instanceof HTMLTextAreaElement));
    if (inField) return;
    const { store } = this;
    const key = event.key.toLowerCase();
    if (key === 'shift' && this.cleavePointer) {
      this.cleavePointer.shiftKey = true;
      this.refreshFaceCleaveOverlay();
      return;
    }

    if (event.code === 'Space') {
      this.spaceDown = true;
      event.preventDefault();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key === 'z') {
      event.preventDefault();
      if (event.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key === 'y') {
      event.preventDefault();
      store.redo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key === 'd') {
      event.preventDefault();
      store.duplicateSelected();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && key === 'g') {
      event.preventDefault();
      if (event.shiftKey) store.ungroupSelected();
      else store.groupSelected();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const viewByKey = Object.entries(VIEW_DEFS).find(([, def]) => def.key === key)?.[0];
    if (viewByKey) {
      // Keys 1–6 change the active pane's view (the app owns the panes).
      if (this.hooks.setView) this.hooks.setView(viewByKey);
      else store.setView(viewByKey);
      return;
    }
    const step = store.grid.snap ? store.grid.cell : 0.25;
    switch (key) {
      case 'o': store.setMode('object'); break;
      case 'v': store.setMode('vertex'); break;
      case 'e': store.setMode('edge'); break;
      case 'a': store.setMode('face'); break;
      case 'f': this.frame(); break;
      case 'b': store.addBox(); break;
      case 'p': store.addSphere(); break;
      case 'y': store.addCylinder(); break;
      case 'c': store.toggleCleave(); break;
      case 's': store.splitSelectedFace(); break;
      case 'x': store.extrudeSelectedFace(); break;
      case 'delete':
      case 'backspace': store.deleteSelected(); break;
      case 'escape':
        if (this.drag?.type === 'marquee' || this.drag?.type === 'cleave') {
          this.drag = null;
          this.marqueeEl.hidden = true;
          this.clearCleaveOverlay();
          if (store.cleaveArmed) {
            store.disarmCleave();
            store.setStatus('Cleave cancelled');
          }
        } else if (store.cleaveArmed) {
          store.disarmCleave();
          store.setStatus('Cleave cancelled');
        } else store.clearSelection();
        break;
      case 'pageup':
        event.preventDefault();
        store.moveSelectedWorld([0, event.shiftKey ? step / 10 : step, 0]);
        break;
      case 'pagedown':
        event.preventDefault();
        store.moveSelectedWorld([0, event.shiftKey ? -step / 10 : -step, 0]);
        break;
      default: break;
    }
  }
}
