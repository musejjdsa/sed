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
import {
  parentOf, translateNodeWorld, worldPosition, moveTargetsWorld,
  elementKindPlural, snapCandidatesForNodes, snapCandidatesForTargets,
  snapCandidatesForSelection, cleavableObjectIds, alignmentSourceCandidates,
  edgeCandidatesForNodes, edgeCandidatesForTargets,
  edgeCandidatesForSelection, alignmentSourceEdges,
} from '../model/scene-model.js';
import { edgesOf } from '../model/mesh-data.js';
import {
  solveDragSnap, solveAlignmentSnap, solveEdgeAlignmentSnap,
  alignmentSnapStatus,
} from '../model/drag-snap.js';
import { resolvePivotDrag } from '../model/pivot.js';
import { normalizeRect, isMarqueeDrag } from '../view/marquee.js';
import {
  cleavePlaneFromLine, alignmentSnapEdgeParameter, resolveFaceCleaveSnap,
  resolveObjectCleaveEndpoint, objectCleaveSnapStatus,
  nearestEdgeIntersection2D,
} from '../model/cleave.js';
import {
  ClickCycle, hoverHitForPick, isGroupDrillModifier,
  mergeHoverCandidate, pickTargetNodeId,
} from '../view/picking.js';
import { hideCleaveOverlay, showCleaveOverlay } from '../view/cleave-overlay.js';
import {
  axisVector, rayAxisParam, rayPlanePoint, rotationAngleDelta,
  scaleFactorFromDistances, snapValue, snapFaceArrowDistance,
  faceArrowSnapIncrement, faceArrowDragDistance,
} from '../view/gizmo.js';
import { elementKey, MODE_HINTS } from './store.js';
import { navigationDragType, wheelZoomFactor } from '../view/navigation.js';
import { cursorFor } from '../view/cursor.js';
import { formatLength, formatLengthVector } from '../model/units.js';
import { effectiveLocked } from '../model/locking.js';

export { MODE_HINTS };

// Status readouts in the current unit system: signed delta
// (metric bare, caller names m once; imperial ft/in per value)
// and a position vector.
const fmt = (v, system) => formatLength(v, system, { signed: true });
const fmtVec = (vec, system) => formatLengthVector(vec, system);
const deltaUnit = (system) => (system === 'imperial' ? '' : ' m');

export class Controller {
  constructor(viewportEl, store, rig, view, hooks = {}) {
    this.el = viewportEl;
    this.store = store;
    this.rig = rig;
    this.view = view;
    // { onActivate, isActive, setView, onCameraChange } — supplied
    // by modeler-app; the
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
    // Last no-drag pointer spot in this pane, so pressing/releasing
    // Ctrl/Cmd under a stationary cursor can refresh the hover
    // preview between group and drilled item (v1.63.0).
    this.hoverPointer = null;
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
    this.cleaveGuideEl = document.createElementNS(svgNs, 'line');
    this.cleaveGuideEl.setAttribute('class', 'cleave-guide');
    this.cleaveSnapSourceEl = document.createElementNS(svgNs, 'circle');
    this.cleaveSnapSourceEl.setAttribute('class', 'cleave-snap-source');
    this.cleaveSnapSourceEl.setAttribute('r', '3.5');
    this.cleaveGhost = null; // current face-cleave ghost candidate
    this.insetDrag = null; // {startX, baseAmount} while inset armed
    this.cleavePointer = null; // last pane pixel while face cleave armed
    // Last pane pixel while object cleave armed (hover preview /
    // Shift re-snap), and the projected snap candidates for this
    // pane's camera/selection (rebuilt when either changes).
    this.objectCleavePointer = null;
    this.objectCleaveCandidatesCache = null;
    // Projected edges of every pickable object, for Alt
    // edge-intersection snap (rebuilt when camera/scene changes).
    this.cleaveEdgesCache = null;
    this.cleaveEl.append(
      this.cleaveGuideEl, this.cleaveLineEl,
      this.cleaveSnapSourceEl, ...this.cleavePointEls,
    );
    hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls,
      [this.cleaveGuideEl, this.cleaveSnapSourceEl]);
    viewportEl.append(this.cleaveEl);
    // Drag snap marker: ring + cross at the vertex/grid point the
    // current drag snapped to (vertex-based snapping, drag-snap.js).
    this.dragSnapEl = document.createElementNS(svgNs, 'svg');
    this.dragSnapEl.setAttribute('class', 'drag-snap-overlay');
    this.dragSnapRingEl = document.createElementNS(svgNs, 'circle');
    this.dragSnapRingEl.setAttribute('class', 'drag-snap-marker');
    this.dragSnapRingEl.setAttribute('r', '7');
    this.dragSnapCrossEls = [0, 1].map(() => {
      const line = document.createElementNS(svgNs, 'line');
      line.setAttribute('class', 'drag-snap-cross');
      return line;
    });
    this.dragSnapEl.append(this.dragSnapRingEl, ...this.dragSnapCrossEls);
    this.dragSnapEl.style.display = 'none';
    viewportEl.append(this.dragSnapEl);
    // Shift alignment overlay (Move gizmo): per aligned axis a
    // cyan dotted guide from the dragged vertex's snapped spot
    // to the source vertex, a ring on the source, and a ring on
    // the dragged vertex. Shared via the store, so every pane
    // draws it (projected), like the cleave markers.
    this.alignmentEl = document.createElementNS(svgNs, 'svg');
    this.alignmentEl.setAttribute('class', 'drag-snap-overlay');
    this.alignmentGuideEls = [0, 1, 2].map(() => {
      const line = document.createElementNS(svgNs, 'line');
      line.setAttribute('class', 'alignment-guide');
      return line;
    });
    this.alignmentSourceEls = [0, 1, 2].map(() => {
      const circle = document.createElementNS(svgNs, 'circle');
      circle.setAttribute('class', 'alignment-source');
      circle.setAttribute('r', '6');
      return circle;
    });
    this.alignmentTargetEls = [0, 1, 2].map(() => {
      const circle = document.createElementNS(svgNs, 'circle');
      circle.setAttribute('class', 'alignment-target');
      circle.setAttribute('r', '8');
      return circle;
    });
    this.alignmentEl.append(
      ...this.alignmentGuideEls,
      ...this.alignmentSourceEls, ...this.alignmentTargetEls,
    );
    this.alignmentEl.style.display = 'none';
    viewportEl.append(this.alignmentEl);
    // Crosshair cursor in every pane while cleave is armed.
    store.addEventListener('change', ({ detail }) => {
      if (detail.kind === 'scene' || detail.kind === 'mode') {
        this.pickCycle.reset();
        this.hoverCandidate = null;
      }
      if (['scene', 'selection', 'mode'].includes(detail.kind)) {
        this.objectCleaveCandidatesCache = null;
        this.cleaveEdgesCache = null;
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
      if (detail.kind === 'gizmo' && !store.gizmoMode) {
        this.view.setGizmoHover(null);
        this.view.setGizmoActive(null);
      }
      if (detail.kind === 'gizmo-snap') this.renderAlignmentOverlay();
      if (detail.kind === 'cleave') {
        this.applyCursor();
        if (!store.cleaveArmed) {
          this.clearCleaveOverlay();
        } else if (store.mode === 'face') {
          // Placed + ghost markers show in every pane (ortho
          // included); the hovered pane publishes the ghost.
          this.renderFaceCleaveOverlay();
        } else if (store.mode === 'object') {
          this.renderObjectCleaveOverlay();
        }
      }
      if ((detail.kind === 'cleave-object' || detail.kind === 'view')
        && store.cleaveArmed && store.mode === 'object') {
        // Start/end dots + line draw in every pane from the
        // shared endpoints (Perspective included, projected).
        this.renderObjectCleaveOverlay();
      }
      if (detail.kind === 'inset') {
        this.applyCursor();
        if (!store.insetArmed) this.insetDrag = null;
      }
      if (detail.kind === 'cleave-ghost' && store.cleaveArmed
        && store.mode === 'face') {
        this.renderFaceCleaveOverlay();
      }
    });

    viewportEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    viewportEl.addEventListener('pointermove', (e) => this.onPointerMove(e));
    viewportEl.addEventListener('pointerup', (e) => this.onPointerUp(e));
    viewportEl.addEventListener('pointercancel', () => {
      if (this.drag?.type === 'pan' || this.drag?.type === 'orbit') {
        this.drag = null;
        this.applyCursor();
      }
      if (this.drag?.type === 'gizmo') this.cancelGizmoDrag();
      if (this.drag?.type === 'pivot') this.cancelPivotDrag();
      if (this.drag?.type === 'face-arrow') store.cancelFaceArrowDrag();
      if (this.drag?.type === 'cleave') store.setCleaveObjectDrag(null);
      store.setGizmoAlignmentSnap(null);
      this.clearDragSnapMarker();
      this.drag = null;
      this.marqueeEl.hidden = true;
      if (store.cleaveArmed && store.mode === 'face') {
        this.renderFaceCleaveOverlay();
      } else if (store.cleaveArmed && store.mode === 'object') {
        this.renderObjectCleaveOverlay();
      } else this.clearCleaveOverlay();
    });
    viewportEl.addEventListener('pointerleave', () => {
      if (this.drag) return;
      store.setPivotHot(false);
      this.hoverCandidate = null;
      this.hoverPointer = null;
      this.view.setHover(null);
      this.view.setGizmoHover(null);
      this.view.setFaceArrowHover(false);
      if (store.cleaveArmed && store.mode === 'face' && this.cleavePointer) {
        // This pane owned the ghost: withdraw it everywhere;
        // the placed marker stays in all panes.
        this.cleaveGhost = null;
        this.cleavePointer = null;
        store.setCleaveGhost(null);
        this.updateCleaveSnapStatus(null);
        this.renderFaceCleaveOverlay();
      }
      if (store.cleaveArmed && store.mode === 'object'
        && this.objectCleavePointer) {
        // This pane owned the hover dot: withdraw it everywhere.
        this.objectCleavePointer = null;
        store.setCleaveObjectPreview(null);
        this.updateObjectCleaveStatus(null);
      }
    });
    viewportEl.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    viewportEl.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') { this.spaceDown = false; this.applyCursor(); }
      if (e.key === 'Shift' && this.cleavePointer) {
        this.cleavePointer.shiftKey = false;
        this.refreshFaceCleaveOverlay();
      }
      if (e.key === 'Shift' && this.objectCleavePointer) {
        this.objectCleavePointer.shiftKey = false;
        this.refreshObjectCleave();
      }
      if (e.key === 'Alt' && this.cleavePointer) {
        this.cleavePointer.altKey = false;
        this.refreshFaceCleaveOverlay();
      }
      if (e.key === 'Alt' && this.objectCleavePointer) {
        this.objectCleavePointer.altKey = false;
        this.refreshObjectCleave();
      }
      // Shift released mid Move-gizmo drag: re-snap without
      // alignment (grid/free fallback) under the stationary
      // cursor, exactly as pressing it re-snaps with alignment.
      if (e.key === 'Shift') {
        this.refreshGizmoShiftSnap(false);
        this.refreshPivotShiftSnap(false);
        this.refreshDragShiftSnap(false);
      }
      if (e.key === 'Control' || e.key === 'Meta') {
        this.refreshDrillHover(e);
      }
    });
    // Losing focus mid-Space-drag must not leave pan stuck on.
    window.addEventListener('blur', () => {
      this.spaceDown = false;
      if (this.cleavePointer?.altKey) {
        this.cleavePointer.altKey = false;
        this.refreshFaceCleaveOverlay();
      }
      if (this.objectCleavePointer?.altKey) {
        this.objectCleavePointer.altKey = false;
        this.refreshObjectCleave();
      }
      this.refreshGizmoShiftSnap(false);
      this.refreshPivotShiftSnap(false);
      this.refreshDragShiftSnap(false);
    });
  }

  // Remove every cleave marker (ghost, placed, dotted/solid
  // line) and forget the ghost candidate/pointer. Called on
  // completion, cancel/Escape, undo/redo and any scene,
  // selection or mode change that disarms the tool.
  clearCleaveOverlay() {
    hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls,
      [this.cleaveGuideEl, this.cleaveSnapSourceEl]);
    this.cleaveGhost = null;
    this.cleavePointer = null;
    this.objectCleavePointer = null;
  }

  // --- drag snap marker ---------------------------------------------------------
  // Ring + cross at the snapped candidate's grid point, in the
  // pane being dragged in. Hidden when the drag isn't snapped
  // (snap off, or a camera-facing Perspective element drag).
  showDragSnapMarker(snap) {
    if (!snap) {
      this.clearDragSnapMarker();
      return;
    }
    const screen = this.view.project(new THREE.Vector3(...snap.point));
    if (screen.behind) {
      this.clearDragSnapMarker();
      return;
    }
    this.dragSnapEl.style.display = '';
    this.dragSnapRingEl.setAttribute('cx', screen.x);
    this.dragSnapRingEl.setAttribute('cy', screen.y);
    const arm = 11;
    const [h, v] = this.dragSnapCrossEls;
    h.setAttribute('x1', screen.x - arm);
    h.setAttribute('x2', screen.x + arm);
    h.setAttribute('y1', screen.y);
    h.setAttribute('y2', screen.y);
    v.setAttribute('x1', screen.x);
    v.setAttribute('x2', screen.x);
    v.setAttribute('y1', screen.y - arm);
    v.setAttribute('y2', screen.y + arm);
  }

  clearDragSnapMarker() {
    if (this.dragSnapEl) this.dragSnapEl.style.display = 'none';
  }

  // Draw the shared Shift alignment markers in THIS pane: guide
  // dragged-vertex -> source vertex, ring on each. Dimmed where
  // the source is occluded in this pane (it was visible in the
  // dragged pane; other panes may see it through the solid).
  renderAlignmentOverlay() {
    const alignments = this.store.gizmoAlignmentSnap;
    if (!alignments?.length) {
      this.alignmentEl.style.display = 'none';
      return;
    }
    let shown = false;
    // Edge-line alignment: guide 0 = source edge segment,
    // guide 1 = dragged edge segment (now collinear), rings on
    // the two midpoints.
    if (alignments.length === 1 && alignments[0].kind === 'edge') {
      const [alignment] = alignments;
      const project = (point) => this.view.project(
        new THREE.Vector3(...point),
      );
      const s0 = project(alignment.source.a);
      const s1 = project(alignment.source.b);
      const d0 = project(alignment.dragged.a);
      const d1 = project(alignment.dragged.b);
      const sourceMid = project(alignment.source.point);
      const draggedMid = project(alignment.dragged.point);
      const all = [s0, s1, d0, d1, sourceMid, draggedMid];
      if (!all.some((pt) => pt.behind)) {
        const occluded = alignment.source.nodeId
          && !this.view.isPointVisible(
            new THREE.Vector3(...alignment.source.point),
            alignment.source.nodeId,
          );
        const dim = occluded ? ' alignment-occluded' : '';
        const draw = (el, a, b) => {
          el.style.display = '';
          el.setAttribute('class', `alignment-guide${dim}`);
          el.setAttribute('x1', a.x); el.setAttribute('y1', a.y);
          el.setAttribute('x2', b.x); el.setAttribute('y2', b.y);
        };
        draw(this.alignmentGuideEls[0], s0, s1);
        draw(this.alignmentGuideEls[1], d0, d1);
        this.alignmentGuideEls[2].style.display = 'none';
        const ring = (el, pt, cls) => {
          el.style.display = '';
          el.setAttribute('class', `${cls}${dim}`);
          el.setAttribute('cx', pt.x); el.setAttribute('cy', pt.y);
        };
        ring(this.alignmentSourceEls[0], sourceMid, 'alignment-source');
        ring(this.alignmentTargetEls[0], draggedMid, 'alignment-target');
        for (let i = 1; i < 3; i += 1) {
          this.alignmentSourceEls[i].style.display = 'none';
          this.alignmentTargetEls[i].style.display = 'none';
        }
        this.alignmentEl.style.display = '';
        return;
      }
    }
    alignments.forEach((alignment, i) => {
      const target = this.view.project(
        new THREE.Vector3(...alignment.dragged.point),
      );
      const sourceWorld = new THREE.Vector3(...alignment.source.point);
      const source = this.view.project(sourceWorld);
      const guide = this.alignmentGuideEls[i];
      const sourceEl = this.alignmentSourceEls[i];
      const targetEl = this.alignmentTargetEls[i];
      if (target.behind || source.behind) {
        guide.style.display = 'none';
        sourceEl.style.display = 'none';
        targetEl.style.display = 'none';
        return;
      }
      shown = true;
      const occluded = alignment.source.nodeId
        && !this.view.isPointVisible(sourceWorld, alignment.source.nodeId);
      const dim = occluded ? ' alignment-occluded' : '';
      guide.style.display = '';
      guide.setAttribute('class', `alignment-guide${dim}`);
      guide.setAttribute('x1', target.x);
      guide.setAttribute('y1', target.y);
      guide.setAttribute('x2', source.x);
      guide.setAttribute('y2', source.y);
      sourceEl.style.display = '';
      sourceEl.setAttribute('class', `alignment-source${dim}`);
      sourceEl.setAttribute('cx', source.x);
      sourceEl.setAttribute('cy', source.y);
      targetEl.style.display = '';
      targetEl.setAttribute('class', `alignment-target${dim}`);
      targetEl.setAttribute('cx', target.x);
      targetEl.setAttribute('cy', target.y);
    });
    for (let i = alignments.length; i < 3; i += 1) {
      this.alignmentGuideEls[i].style.display = 'none';
      this.alignmentSourceEls[i].style.display = 'none';
      this.alignmentTargetEls[i].style.display = 'none';
    }
    this.alignmentEl.style.display = shown ? '' : 'none';
  }

  // Shift pressed/released during a Move-gizmo drag in this
  // pane: recompute the drag total at the last pointer position
  // with the new Shift state, so alignment engages/disengages
  // live without waiting for mouse movement.
  refreshGizmoShiftSnap(shiftKey) {
    const { drag } = this;
    if (drag?.type !== 'gizmo') return;
    if (drag.shiftKey === shiftKey || !drag.lastPointer) return;
    drag.shiftKey = shiftKey;
    this.onGizmoDragMove(
      { ...drag.lastPointer, shiftKey }, { force: true },
    );
  }

  // Shift pressed/released during an object/element drag:
  // re-snap at the last pointer position, like the gizmo.
  refreshDragShiftSnap(shiftKey) {
    const { drag } = this;
    if (!['nodes', 'vertices'].includes(drag?.type)) return;
    if (drag.shiftKey === shiftKey || !drag.lastPointer || !drag.moved) return;
    drag.shiftKey = shiftKey;
    this.onPointerMove({ ...drag.lastPointer, shiftKey });
  }

  // Status suffix naming the snapped point (" · Snap vertex 3
  // of Box A"), or '' when the drag isn't snapped.
  dragSnapStatus(snap) {
    return snap ? ` · Snap ${snap.label}` : '';
  }

  // Depth tie-break for coincident candidates (top/bottom vertex
  // pair in Top view): prefer the one nearer the camera.
  dragSnapTieDepth() {
    if (this.rig.isOrtho) {
      const axis = [0, 1, 2].find(
        (a) => a !== this.rig.def.uAxis && a !== this.rig.def.vAxis,
      );
      // u × v points out of the screen toward the camera; the
      // nearer candidate has the larger coordinate along it.
      const out = new THREE.Vector3(...this.rig.def.u)
        .cross(new THREE.Vector3(...this.rig.def.v));
      return { axis, sign: Math.sign(out.getComponent(axis)) || 1 };
    }
    return { axis: 1, sign: 1 }; // ground plane: topmost wins
  }

  // --- navigation ---------------------------------------------------------------
  // Tell the app this pane's camera moved, so ortho panes can
  // redraw this pane's Perspective camera/frustum live (when
  // that setting is on). Cheap no-op otherwise.
  notifyCameraChange() {
    this.hooks.onCameraChange?.();
  }

  onWheel(event) {
    this.hooks.onActivate?.();
    this.pickCycle.reset(); // camera moved: the stack changed
    event.preventDefault();
    const factor = wheelZoomFactor(event.deltaY, event.deltaMode);
    this.rig.zoom(factor, this.view.ndcFromEvent(event));
    this.view.rebuildGrid();
    this.view.rebuildOverlay();
    this.view.requestRender();
    this.notifyCameraChange();
    this.refreshFaceCleaveOverlay();
    this.refreshObjectCleave();
  }

  // Frame the selection (objects/groups/elements/reference) when
  // something is selected; the whole scene only when nothing is.
  // Startup/import/new-scene framing passes announce:false (and
  // useSelection:false) so it fits the whole scene without
  // overwriting the status those actions just set.
  frame({ announce = true, useSelection = true } = {}) {
    const { box, framedSelection } = this.view.frameBounds(
      useSelection ? this.store.selection : { nodes: [], elements: [] },
    );
    this.rig.frame(box);
    this.view.rebuildGrid();
    // Screen-constant overlay sizes (gizmo/pivot/camera marker)
    // depend on the new zoom.
    this.view.rebuildOverlay();
    this.view.requestRender();
    this.notifyCameraChange();
    this.refreshFaceCleaveOverlay();
    this.refreshObjectCleave();
    if (announce) {
      this.store.setStatus(framedSelection ? 'Framed selection' : 'Framed scene');
    }
  }

  // Cursor affordance from the pure model (cursor.js): callers
  // pass only what they know (hover kind, handle, …); armed tools,
  // drag, gizmo mode and Space come from live state.
  // Ctrl/Cmd pressed or released under a stationary cursor:
  // re-run the hover pick at the remembered spot so the preview
  // switches between the top-level group and the drilled item
  // (and, in Vertex mode, between active-only and all vertices)
  // without waiting for the mouse to move.
  refreshDrillHover(event) {
    if (!this.hoverPointer || this.drag
      || this.store.cleaveArmed || this.store.insetArmed) return;
    this.onPointerMove({
      clientX: this.hoverPointer.clientX,
      clientY: this.hoverPointer.clientY,
      shiftKey: Boolean(event.shiftKey),
      altKey: Boolean(event.altKey),
      ctrlKey: Boolean(event.ctrlKey),
      metaKey: Boolean(event.metaKey),
    });
  }

  applyCursor(state = {}) {
    this.el.style.cursor = cursorFor({
      dragType: this.drag?.type ?? null,
      cleaveArmed: this.store.cleaveArmed,
      insetArmed: this.store.insetArmed,
      gizmoMode: this.store.gizmoMode,
      spaceDown: this.spaceDown,
      ...state,
    });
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
      // Ctrl/Cmd drills past groups AND past the active-object
      // restriction: the vertex beneath the pointer is selectable
      // even when its (grouped) object is not active yet.
      return this.view.pickVertexCandidates(ndc.px, ndc.py, 12, {
        allObjects: isGroupDrillModifier(event),
      }).map((hit) => ({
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
      const figureHit = this.view.pickFigure(ndc);
      const faceDistance = faceHit
        ? faceHit.point.distanceTo(this.rig.camera.position) : Infinity;
      // A 'front' reference overlays everything; otherwise the
      // nearest of figure / normal reference / object surface
      // wins ('behind' references yield to both).
      if (refHit?.depth === 'front') {
        return { kind: 'object', nodeId: refHit.nodeId, index: -1, point: refHit.point };
      }
      if (figureHit && figureHit.distance < faceDistance
        && (!refHit || refHit.depth === 'behind'
          || figureHit.distance < refHit.distance)) {
        return { kind: 'object', nodeId: figureHit.nodeId, index: -1, point: figureHit.point };
      }
      if (refHit && (!faceHit || (refHit.depth === 'normal'
        && refHit.distance < faceDistance))) {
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
    // A hover remembered before the object was locked must not
    // resurrect it into the click stack.
    if (effectiveLocked(this.store.scene, element.nodeId)) return false;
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
    // Locked nodes never drag (selection already excludes them;
    // this is the belt-and-braces for stale drag setups).
    const unique = [...new Set(ids)].filter((id) => {
      const node = this.store.scene.nodes[id];
      return node && !effectiveLocked(this.store.scene, id);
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

  // Projected snap points of the SELECTED object(s) (groups
  // expanded): every vertex and every edge midpoint (50%).
  // Occlusion-consistent like picking: Solids/Rendered snap only
  // to directly visible points (a back corner/midpoint behind
  // the solid never wins); Wireframe snaps through. A pure mask
  // undrawn in a Rendered pane is excluded with the pickables.
  // Cached per camera/selection — pointermove streams would
  // otherwise re-project and re-raycast the whole selection.
  objectCleaveSnapCandidates() {
    const { store } = this;
    const key = JSON.stringify([
      store.selection.nodes, this.view.renderMode, this.rig.view,
      this.rig.center.toArray(), this.rig.frustumHeight,
      this.rig.aspect, this.view.width, this.view.height,
    ]);
    if (this.objectCleaveCandidatesCache?.key === key) {
      return this.objectCleaveCandidatesCache.candidates;
    }
    const pickable = new Set(this.view.pickableObjectIds());
    const candidates = [];
    const ids = cleavableObjectIds(store.scene, store.selection.nodes)
      .filter((id) => pickable.has(id));
    for (const nodeId of ids) {
      const node = store.scene.nodes[nodeId];
      const verts = this.view.worldVertices(nodeId);
      verts.forEach((point, index) => {
        const screen = this.view.project(point);
        if (screen.behind) return;
        if (!this.view.isPointVisible(point, nodeId)) return;
        candidates.push({
          kind: 'vertex',
          x: screen.x,
          y: screen.y,
          world: point.toArray(),
          nodeId,
          index,
          label: `vertex ${index} of ${node.name}`,
        });
      });
      for (const [a, b] of edgesOf(node.mesh)) {
        const point = verts[a].clone().add(verts[b]).multiplyScalar(0.5);
        const screen = this.view.project(point);
        if (screen.behind) continue;
        if (!this.view.isPointVisible(point, nodeId)) continue;
        candidates.push({
          kind: 'midpoint',
          x: screen.x,
          y: screen.y,
          world: point.toArray(),
          nodeId,
          edge: [a, b],
          label: `midpoint of edge ${a}–${b} of ${node.name}`,
        });
      }
    }
    // Coincident front/back points (Wireframe sees both) tie on
    // screen distance in the solver; nearest-camera first makes
    // the visible one win the tie and get named.
    const cameraPos = this.rig.camera.position;
    candidates.sort((a, b) => (
      cameraPos.distanceTo(new THREE.Vector3(...a.world))
      - cameraPos.distanceTo(new THREE.Vector3(...b.world))
    ));
    this.objectCleaveCandidatesCache = { key, candidates };
    return candidates;
  }

  // Every pickable object's edges projected into this pane, for
  // Alt edge-intersection snap: any two edges crossing on screen
  // count, selected or not (reference planes have no mesh edges
  // and never take part). Cached per camera/render mode; scene,
  // selection and mode changes invalidate it (constructor).
  cleaveProjectedEdges() {
    const key = JSON.stringify([
      this.view.renderMode, this.rig.view,
      this.rig.center.toArray(), this.rig.frustumHeight,
      this.rig.aspect, this.view.width, this.view.height,
    ]);
    if (this.cleaveEdgesCache?.key === key) {
      return this.cleaveEdgesCache.edges;
    }
    const edges = [];
    for (const nodeId of this.view.pickableObjectIds()) {
      const node = this.store.scene.nodes[nodeId];
      const verts = this.view.worldVertices(nodeId);
      const screen = verts.map((point) => this.view.project(point));
      for (const [a, b] of edgesOf(node.mesh)) {
        if (screen[a].behind || screen[b].behind) continue;
        edges.push({
          nodeId,
          a,
          b,
          ax: screen[a].x,
          ay: screen[a].y,
          bx: screen[b].x,
          by: screen[b].y,
          worldA: verts[a],
          worldB: verts[b],
        });
      }
    }
    this.cleaveEdgesCache = { key, edges };
    return edges;
  }

  // Nearest projected edge intersection to a pane pixel (Alt
  // held, ortho panes only), or null. Occlusion-consistent like
  // picking: in Solids/Rendered the crossing point must be
  // directly visible along BOTH edges (a back edge hidden behind
  // the solid isn't drawn there, so its crossing isn't either);
  // Wireframe crosses through everything. `primaryEdges` (a Set
  // of 'nodeId:a:b' keys, either order) restricts crossings to
  // those involving a primary edge — the armed face's edges in
  // Face mode — and orients the result primary-first.
  cleaveIntersection(px, py, primaryEdges = null) {
    if (!this.rig.isOrtho) return null;
    let edges = this.cleaveProjectedEdges();
    if (primaryEdges) {
      edges = edges.map((edge) => ({
        ...edge,
        primary: primaryEdges.has(`${edge.nodeId}:${edge.a}:${edge.b}`)
          || primaryEdges.has(`${edge.nodeId}:${edge.b}:${edge.a}`),
      }));
    }
    return nearestEdgeIntersection2D(px, py, edges, {
      accept: (hit) => {
        const onEdge = hit.edge.worldA.clone()
          .lerp(hit.edge.worldB, hit.t);
        const onOther = hit.otherEdge.worldA.clone()
          .lerp(hit.otherEdge.worldB, hit.u);
        return this.view.isPointVisible(onEdge, hit.edge.nodeId)
          && this.view.isPointVisible(onOther, hit.otherEdge.nodeId);
      },
    });
  }

  // One snapped object-cleave endpoint for a pane pixel:
  // Alt edge intersection > vertex (14px) > edge midpoint
  // (12px) > Shift alignment > grid > free
  // (resolveObjectCleaveEndpoint). No Shift needed for
  // vertex/midpoint snap any more.
  objectCleaveEndpoint(px, py, shiftKey, altKey = false) {
    const { store } = this;
    let intersection = null;
    if (altKey) {
      const hit = this.cleaveIntersection(px, py);
      if (hit) {
        intersection = {
          x: hit.x,
          y: hit.y,
          dist: hit.dist,
          // The cleave plane contains the view direction, so
          // only the in-plane coordinates matter: the view-plane
          // point at the crossing pixel is exact.
          world: this.viewPlanePoint(hit.x, hit.y),
          edges: [hit.edge, hit.otherEdge].map((edge) => ({
            nodeId: edge.nodeId, a: edge.a, b: edge.b,
          })),
        };
      }
    }
    return resolveObjectCleaveEndpoint(this.viewPlanePoint(px, py), {
      px,
      py,
      candidates: this.objectCleaveSnapCandidates(),
      axes: [this.rig.def.uAxis, this.rig.def.vAxis],
      cell: store.grid.cell,
      gridSnap: store.grid.snap,
      shiftKey,
      altKey,
      intersection,
    });
  }

  updateObjectCleaveStatus(endpoint) {
    const { store } = this;
    const text = objectCleaveSnapStatus(endpoint);
    if (store.status !== text) store.setStatus(text);
  }

  // Hover preview: one dot where the cleave would begin, snapped
  // live under the cursor, published for every pane.
  publishObjectCleavePreview(px, py, shiftKey, altKey = false) {
    this.objectCleavePointer = { px, py, shiftKey, altKey };
    const endpoint = this.objectCleaveEndpoint(px, py, shiftKey, altKey);
    this.store.setCleaveObjectPreview(endpoint);
    this.updateObjectCleaveStatus(endpoint);
    this.renderObjectCleaveOverlay();
  }

  // Publish the drag's start/end endpoints (both snapped; the
  // start re-snaps too, so pressing Shift mid-drag can
  // alignment-snap either end) for every pane, and name the end
  // snap in the status bar.
  publishObjectCleaveDrag() {
    const { drag, store } = this;
    if (drag?.type !== 'cleave' || !store.cleaveArmed) return;
    drag.startEndpoint = this.objectCleaveEndpoint(
      drag.startPx, drag.startPy, drag.shiftKey, drag.altKey,
    );
    drag.endEndpoint = this.objectCleaveEndpoint(
      drag.px, drag.py, drag.shiftKey, drag.altKey,
    );
    this.store.setCleaveObjectDrag({
      start: drag.startEndpoint, end: drag.endEndpoint,
    });
    this.updateObjectCleaveStatus(drag.endEndpoint);
    this.renderObjectCleaveOverlay();
  }

  // Recompute hover/drag endpoints after Shift or camera moves
  // so the dots stay glued to their snap points under a
  // stationary cursor; panes without the pointer just re-project
  // the shared endpoints.
  refreshObjectCleave() {
    const { store } = this;
    if (!store.cleaveArmed || store.mode !== 'object') return;
    if (this.drag?.type === 'cleave') {
      this.drag.shiftKey = this.objectCleavePointer?.shiftKey
        ?? this.drag.shiftKey;
      this.drag.altKey = this.objectCleavePointer?.altKey
        ?? this.drag.altKey;
      this.publishObjectCleaveDrag();
    } else if (this.objectCleavePointer && this.rig.isOrtho) {
      const { px, py, shiftKey, altKey } = this.objectCleavePointer;
      this.publishObjectCleavePreview(px, py, shiftKey, altKey);
    } else {
      this.renderObjectCleaveOverlay();
    }
  }

  // Draw the shared object-cleave endpoints in THIS pane: hover
  // dot before the drag, start dot + end dot + line during it.
  // Marker per snap kind — vertex solid accent, midpoint solid
  // green, alignment cyan, grid/free hollow — dimmed where the
  // snapped point is on the far side of the solid in this pane.
  renderObjectCleaveOverlay() {
    const { store } = this;
    const drag = store.cleaveObjectDrag;
    const endpoints = drag
      ? [drag.start, drag.end]
      : (store.cleaveObjectPreview ? [store.cleaveObjectPreview] : []);
    const points = endpoints.map((endpoint) => {
      const world = new THREE.Vector3(...endpoint.world);
      const screen = this.view.project(world);
      if (screen.behind) return null;
      const nodeId = endpoint.snap?.nodeId;
      return {
        ...screen,
        endpoint,
        occluded: Boolean(nodeId)
          && !this.view.isPointVisible(world, nodeId),
      };
    });
    if (!points.some(Boolean)) {
      hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls,
        [this.cleaveGuideEl, this.cleaveSnapSourceEl]);
      return;
    }
    showCleaveOverlay(this.cleaveEl);
    this.cleavePointEls.forEach((el, i) => {
      // A lone hover dot uses the end marker slot.
      const point = points.length === 1
        ? (i === 1 ? points[0] : null) : points[i];
      el.style.display = point ? '' : 'none';
      if (!point) return;
      const kind = point.endpoint.snap?.kind ?? 'free';
      const role = points.length === 1 ? 'cleave-hover'
        : (i === 0 ? 'cleave-start' : 'cleave-end');
      el.setAttribute('class',
        `cleave-point ${role} cleave-snap-${kind}`
        + (point.occluded ? ' cleave-occluded' : ''));
      el.setAttribute('r', kind === 'intersection' ? '7.5'
        : (kind === 'vertex' || kind === 'midpoint' ? '6.5' : '5.5'));
      el.setAttribute('cx', point.x);
      el.setAttribute('cy', point.y);
    });
    if (points.length === 2 && points[0] && points[1]) {
      this.cleaveLineEl.style.display = '';
      this.cleaveLineEl.setAttribute('class', 'cleave-line');
      this.cleaveLineEl.setAttribute('x1', points[0].x);
      this.cleaveLineEl.setAttribute('y1', points[0].y);
      this.cleaveLineEl.setAttribute('x2', points[1].x);
      this.cleaveLineEl.setAttribute('y2', points[1].y);
    } else {
      this.cleaveLineEl.style.display = 'none';
    }
    // Shift alignment guide: endpoint -> source vertex (end
    // preferred, then start/hover).
    const guideIndex = [points.length - 1, 0].find((i) => (
      points[i]?.endpoint.snap?.kind === 'alignment'
    ));
    let source = null;
    if (guideIndex !== undefined && points[guideIndex]) {
      const projected = this.view.project(new THREE.Vector3(
        ...points[guideIndex].endpoint.snap.sourceWorld,
      ));
      if (!projected.behind) source = projected;
    }
    if (source) {
      const point = points[guideIndex];
      this.cleaveGuideEl.style.display = '';
      this.cleaveGuideEl.setAttribute('x1', point.x);
      this.cleaveGuideEl.setAttribute('y1', point.y);
      this.cleaveGuideEl.setAttribute('x2', source.x);
      this.cleaveGuideEl.setAttribute('y2', source.y);
      this.cleaveSnapSourceEl.style.display = '';
      this.cleaveSnapSourceEl.setAttribute('cx', source.x);
      this.cleaveSnapSourceEl.setAttribute('cy', source.y);
    } else {
      this.cleaveGuideEl.style.display = 'none';
      this.cleaveSnapSourceEl.style.display = 'none';
    }
  }

  // --- two-point face cleave ------------------------------------------------------
  // Ghost candidate under the cursor: nearest visible edge point
  // of the armed face (view does occlusion), snapped along the
  // edge — grid increments normally, the edge midpoint when the
  // ghost is near it; Shift snaps to an existing corner when near
  // one, else alignment-snaps so one coordinate matches a vertex
  // on another edge (view-plane axes in ortho, any axis in
  // Perspective), with guide + status from the snap. Alt (ortho
  // panes) snaps to where another visible edge crosses a face
  // edge on screen, re-aiming the ghost at that face edge.
  // Priority (resolveFaceCleaveSnap): Alt intersection, then
  // Shift corner/alignment, then midpoint, then grid.
  faceCleaveGhost(px, py, shiftKey, altKey = false) {
    const { store } = this;
    const target = store.cleaveFaceTarget;
    if (!target) return null;
    let hit = this.view.faceCleavePoint(px, py, target.nodeId, target.index);
    let intersectionSnap = null;
    if (altKey && this.rig.isOrtho) {
      const ring = store.scene.nodes[target.nodeId]
        ?.mesh?.faces?.[target.index] ?? [];
      const primaryEdges = new Set(ring.map((a, i) => (
        `${target.nodeId}:${a}:${ring[(i + 1) % ring.length]}`
      )));
      const crossing = this.cleaveIntersection(px, py, primaryEdges);
      if (crossing) {
        const edge = crossing.edge; // primary-first
        hit = {
          a: edge.a,
          b: edge.b,
          t: crossing.t,
          ax: edge.ax,
          ay: edge.ay,
          bx: edge.bx,
          by: edge.by,
          worldA: edge.worldA,
          worldB: edge.worldB,
          vertices: hit?.vertices ?? [],
        };
        intersectionSnap = {
          t: crossing.t,
          dist: crossing.dist,
          x: crossing.x,
          y: crossing.y,
          otherEdge: {
            nodeId: crossing.otherEdge.nodeId,
            a: crossing.otherEdge.a,
            b: crossing.otherEdge.b,
          },
        };
      }
    }
    if (!hit) return null;
    const a = hit.worldA.toArray();
    const b = hit.worldB.toArray();
    let alignmentSnap = null;
    if (shiftKey && !intersectionSnap) {
      const corner = Math.hypot(px - hit.ax, py - hit.ay) <= 24
        || Math.hypot(px - hit.bx, py - hit.by) <= 24;
      if (!corner) {
        alignmentSnap = alignmentSnapEdgeParameter({
          a,
          b,
          t: hit.t,
          ax: hit.ax,
          ay: hit.ay,
          bx: hit.bx,
          by: hit.by,
          // Occlusion-consistent like the ghost itself: in
          // Solids/Rendered only directly visible vertices source
          // an alignment; Wireframe snaps through.
          vertices: (hit.vertices ?? [])
            .filter((vertex) => !vertex.behind
              && this.view.isPointVisible(vertex.world, target.nodeId))
            .map((vertex) => ({ ...vertex, world: vertex.world.toArray() })),
          axes: this.rig.isOrtho
            ? [this.rig.def.uAxis, this.rig.def.vAxis] : [0, 1, 2],
          edgeIndices: [hit.a, hit.b],
        });
      }
    }
    const { t, snap } = resolveFaceCleaveSnap({
      a,
      b,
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
      altKey,
      intersectionSnap,
      alignmentSnap,
    });
    const world = hit.worldA.clone().lerp(hit.worldB, t);
    const screen = this.view.project(world);
    return {
      a: hit.a, b: hit.b, t, x: screen.x, y: screen.y, world, snap,
    };
  }

  // Publish this pane's ghost to the store (all panes draw it)
  // and reflect any Shift alignment snap in the status bar.
  publishFaceCleaveGhost(ghost) {
    this.cleaveGhost = ghost;
    this.store.setCleaveGhost(ghost);
    this.updateCleaveSnapStatus(ghost);
    this.renderFaceCleaveOverlay();
  }

  updateCleaveSnapStatus(ghost) {
    const { store } = this;
    if (ghost?.snap?.kind === 'intersection') {
      const text = 'Snap edge intersection';
      if (store.status !== text) store.setStatus(text);
    } else if (ghost?.snap?.kind === 'midpoint') {
      if (store.status !== 'Snap midpoint') store.setStatus('Snap midpoint');
    } else if (ghost?.snap?.kind === 'alignment') {
      const axis = 'XYZ'[ghost.snap.axis];
      const value = Number(ghost.snap.value.toFixed(6));
      const text = `Snap ${axis} = ${value} (vertex ${ghost.snap.vertexIndex})`;
      if (store.status !== text) store.setStatus(text);
    } else if (store.status.startsWith('Snap ')) {
      store.setStatus(store.cleavePoint
        ? 'Cleave: click a point on another edge'
        : 'Cleave: click a point on a face edge');
    }
  }

  // Screen position of an edge point {a, b, t} on the armed face
  // in THIS pane, or null behind the camera. Markers draw in
  // every pane regardless of occlusion (dimmed when occluded) —
  // the vertex must be visible in ortho panes too, where its
  // edge is often edge-on or behind the solid from that side.
  cleavePointScreen(point) {
    const { store } = this;
    if (!point || !store.cleaveFaceTarget) return null;
    const verts = this.view.worldVertices(store.cleaveFaceTarget.nodeId);
    if (!verts[point.a] || !verts[point.b]) return null;
    const world = verts[point.a].clone().lerp(verts[point.b], point.t);
    const screen = this.view.project(world);
    if (screen.behind) return null;
    return {
      ...screen,
      occluded: !this.view.isPointVisible(
        world, store.cleaveFaceTarget.nodeId,
      ),
    };
  }

  // Draw ghost (hollow) and/or placed (solid) markers, the
  // dotted chord between them, and the Shift alignment guide to
  // the source vertex — in every pane, from the shared store
  // ghost, so ortho panes track the hovered pane live.
  renderFaceCleaveOverlay() {
    const { store } = this;
    const placed = this.cleavePointScreen(store.cleavePoint);
    const ghost = this.cleavePointScreen(store.cleaveGhost);
    const [placedEl, ghostEl] = this.cleavePointEls;
    if (!placed && !ghost) {
      hideCleaveOverlay(this.cleaveEl, this.cleaveLineEl, this.cleavePointEls,
        [this.cleaveGuideEl, this.cleaveSnapSourceEl]);
      return;
    }
    showCleaveOverlay(this.cleaveEl);
    const show = (el, point, className, r) => {
      el.style.display = point ? '' : 'none';
      if (!point) return;
      el.setAttribute('class',
        point.occluded ? `${className} cleave-occluded` : className);
      el.setAttribute('r', String(r));
      el.setAttribute('cx', point.x);
      el.setAttribute('cy', point.y);
    };
    // Midpoint- and intersection-snapped points get distinct
    // markers (solid, bright ring) in every pane, ghost and
    // placed alike.
    const placedMid = store.cleavePoint?.midpoint;
    const placedCross = store.cleavePoint?.intersection;
    const ghostMid = store.cleaveGhost?.snap?.kind === 'midpoint';
    const ghostCross = store.cleaveGhost?.snap?.kind === 'intersection';
    show(placedEl, placed,
      `cleave-point cleave-placed${placedMid ? ' cleave-midpoint' : ''}`
      + `${placedCross ? ' cleave-intersection' : ''}`,
      placedCross ? 7.5 : (placedMid ? 6.5 : 5.5));
    show(ghostEl, ghost,
      `cleave-point cleave-ghost${ghostMid ? ' cleave-midpoint' : ''}`
      + `${ghostCross ? ' cleave-intersection' : ''}`,
      ghostCross ? 8.5 : (ghostMid ? 8 : 7));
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
    // Alignment guide: ghost -> source vertex, distinct colour.
    const snap = store.cleaveGhost?.snap;
    let source = null;
    if (ghost && snap?.kind === 'alignment' && store.cleaveFaceTarget) {
      const verts = this.view.worldVertices(store.cleaveFaceTarget.nodeId);
      if (verts[snap.vertexIndex]) {
        const projected = this.view.project(verts[snap.vertexIndex]);
        if (!projected.behind) source = projected;
      }
    }
    if (source) {
      this.cleaveGuideEl.style.display = '';
      this.cleaveGuideEl.setAttribute('x1', ghost.x);
      this.cleaveGuideEl.setAttribute('y1', ghost.y);
      this.cleaveGuideEl.setAttribute('x2', source.x);
      this.cleaveGuideEl.setAttribute('y2', source.y);
      this.cleaveSnapSourceEl.style.display = '';
      this.cleaveSnapSourceEl.setAttribute('cx', source.x);
      this.cleaveSnapSourceEl.setAttribute('cy', source.y);
    } else {
      this.cleaveGuideEl.style.display = 'none';
      this.cleaveSnapSourceEl.style.display = 'none';
    }
  }

  // Recompute the ghost after the camera moves (pan/orbit/zoom)
  // so it stays glued to its edge under the stationary cursor;
  // panes without the cursor just re-project the shared markers.
  refreshFaceCleaveOverlay() {
    const { store } = this;
    if (!store.cleaveArmed || store.mode !== 'face') return;
    if (!this.cleavePointer) {
      this.renderFaceCleaveOverlay();
      return;
    }
    const { px, py, shiftKey, altKey } = this.cleavePointer;
    this.publishFaceCleaveGhost(
      this.faceCleaveGhost(px, py, shiftKey, altKey),
    );
  }

  // --- transform gizmo ----------------------------------------------------------
  rayFromEvent(event) {
    const ndc = this.view.ndcFromEvent(event);
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.rig.camera);
    return {
      origin: raycaster.ray.origin.toArray(),
      dir: raycaster.ray.direction.toArray(),
      px: ndc.px,
      py: ndc.py,
    };
  }

  gizmoHandleLabel(handle) {
    const tool = { move: 'Move', rotate: 'Rotate', scale: 'Scale' }[this.store.gizmoMode];
    return `${tool} ${handle.name}`;
  }

  // Visible alignment source vertices for a Move-gizmo drag:
  // every vertex of every pickable object in this pane (all
  // scene objects; pure masks are not pickable in Rendered
  // panes, ghost masks stay in Solids/Wireframe), excluding the
  // dragged vertices, occlusion-filtered like picking
  // (Solids/Rendered directly visible only, Wireframe through).
  // Nearest-camera first so coincident front/back sources name
  // the visible one on ties.
  alignmentSourceVertices(draggedCandidates) {
    const { store } = this;
    const sources = alignmentSourceCandidates(
      store.scene,
      this.view.pickableObjectIds(),
      draggedCandidates,
      (candidate) => {
        const point = new THREE.Vector3(...candidate.point);
        return !this.view.project(point).behind
          && this.view.isPointVisible(point, candidate.nodeId);
      },
    );
    const cameraPos = this.rig.camera.position;
    sources.sort((a, b) => (
      cameraPos.distanceTo(new THREE.Vector3(...a.point))
      - cameraPos.distanceTo(new THREE.Vector3(...b.point))
    ));
    return sources;
  }

  // Visible source edges for Shift edge-line alignment: same
  // pickable set + occlusion rule as source vertices (an edge
  // counts visible when its midpoint or either endpoint is
  // directly visible; Wireframe sees through everything).
  alignmentSourceEdgeList(draggedEdges) {
    const { store } = this;
    return alignmentSourceEdges(
      store.scene,
      this.view.pickableObjectIds(),
      draggedEdges,
      (edge) => [edge.a, edge.b,
        edge.a.map((c, i) => (c + edge.b[i]) / 2),
      ].some((point) => {
        const v = new THREE.Vector3(...point);
        return !this.view.project(v).behind
          && this.view.isPointVisible(v, edge.nodeId);
      }),
    );
  }

  // Screen basis + scale for edge-line alignment in this pane.
  alignmentView(focus) {
    if (this.rig.isOrtho) {
      return {
        viewRight: [...this.rig.def.u],
        viewUp: [...this.rig.def.v],
        pixelsPerMetre: this.view.height / this.rig.frustumHeight,
      };
    }
    const camera = this.rig.perspCamera;
    const right = new THREE.Vector3()
      .setFromMatrixColumn(camera.matrix, 0).normalize();
    const up = new THREE.Vector3()
      .setFromMatrixColumn(camera.matrix, 1).normalize();
    const distance = focus
      ? new THREE.Vector3(...focus).distanceTo(camera.position)
      : this.rig.orbitRadius;
    return {
      viewRight: right.toArray(),
      viewUp: up.toArray(),
      pixelsPerMetre: this.view.height
        / (2 * Math.max(distance, 0.1)
          * Math.tan(camera.fov * Math.PI / 360)),
    };
  }

  // Shift alignment, standardized: vertex-coordinate alignment
  // and edge-line alignment compete on screen correction —
  // whichever click is nearer wins (ties to the vertex, the
  // more precise point). An edge win claims every drag axis
  // (grid-snapping afterwards would break the line); a vertex
  // win claims only its aligned axes, the rest grid/free.
  solveShiftAlignment({
    draggedCandidates, draggedEdges, sources, sourceEdges,
    axes, correctionBasis, delta, focus,
  }) {
    let vertex = { delta, alignments: [] };
    if (axes?.length) {
      const ppm = [0, 1, 2].map((axis) => {
        const a = this.view.project(new THREE.Vector3(...focus));
        const b = this.view.project(new THREE.Vector3(
          ...focus.map((c, i) => c + (i === axis ? 1 : 0)),
        ));
        return Math.hypot(b.x - a.x, b.y - a.y);
      });
      vertex = solveAlignmentSnap({
        dragged: draggedCandidates, sources, axes, delta,
        pixelsPerMetre: ppm,
      });
    }
    const edge = solveEdgeAlignmentSnap({
      draggedEdges,
      sourceEdges,
      delta,
      ...this.alignmentView(focus),
      correctionBasis: correctionBasis
        ?? (axes ?? []).map((axis) => axisVector(axis)),
    });
    const vertexDistance = vertex.alignments.length
      ? Math.min(...vertex.alignments.map((a) => a.distancePx))
      : Infinity;
    if (edge.alignment && edge.alignment.distancePx < vertexDistance - 1e-9) {
      return {
        delta: edge.delta,
        alignments: [edge.alignment],
        claimedAxes: new Set(axes ?? [0, 1, 2]),
      };
    }
    return {
      delta: vertex.delta,
      alignments: vertex.alignments,
      claimedAxes: new Set(vertex.alignments.map((a) => a.axis)),
    };
  }

  // Start a gizmo drag on a picked handle. Returns false when the
  // handle can't drag in this view (axis pointing at the camera).
  startGizmoDrag(event, handle) {
    const { store } = this;
    const centroid = store.gizmoCentroid();
    if (!centroid) return false;
    const ray = this.rayFromEvent(event);
    const snapCandidates = snapCandidatesForSelection(
      store.scene, store.selection, centroid,
    );
    const drag = {
      type: 'gizmo',
      handle,
      mode: store.gizmoMode,
      centroid,
      snapshot: store.beginGizmoDrag(),
      historyBegun: false,
      moved: false,
      startX: event.clientX,
      startY: event.clientY,
      appliedDelta: [0, 0, 0],
      // Vertex snap candidates at drag start (Move handles snap
      // by the nearest vertex, centroid fallback — drag-snap.js).
      snapCandidates,
      snap: null,
      // Shift alignment: visible source vertices snapshotted at
      // drag start (all scene objects — pickableObjectIds drops
      // pure masks in Rendered panes; occlusion per this pane's
      // render mode; dragged vertices excluded). Snapshotting
      // keeps the candidate set stable while the dragged
      // geometry moves through it.
      alignmentSources: store.gizmoMode === 'move'
        ? this.alignmentSourceVertices(snapCandidates)
        : [],
      draggedEdges: store.gizmoMode === 'move'
        ? edgeCandidatesForSelection(store.scene, store.selection)
        : [],
      alignmentSourceEdges: [],
      alignmentSnap: null,
      shiftKey: Boolean(event.shiftKey),
      lastPointer: null,
      // Screen length of 1m along each world axis at the
      // centroid: the alignment threshold is in screen pixels
      // along the drag axis.
      axisPixelsPerMetre: [0, 1, 2].map((axis) => {
        const a = this.view.project(new THREE.Vector3(...centroid));
        const b = this.view.project(new THREE.Vector3(
          ...centroid.map((c, i) => c + (i === axis ? 1 : 0)),
        ));
        return Math.hypot(b.x - a.x, b.y - a.y);
      }),
      appliedDegrees: 0,
      rawDegrees: 0,
      appliedFactor: 1,
    };
    if (store.gizmoMode === 'move') {
      drag.alignmentSourceEdges = this.alignmentSourceEdgeList(
        drag.draggedEdges,
      );
    }
    if (handle.kind === 'axis') {
      drag.startParam = rayAxisParam(
        ray.origin, ray.dir, centroid, axisVector(handle.axis),
      );
      if (drag.startParam === null
        || (store.gizmoMode === 'scale' && Math.abs(drag.startParam) < 1e-6)) {
        store.setStatus(
          `${handle.name} axis points at the camera — drag it in another pane`,
        );
        return false;
      }
    } else if (handle.kind === 'plane' || handle.kind === 'ring') {
      drag.startPlanePoint = rayPlanePoint(
        ray.origin, ray.dir, centroid, axisVector(handle.axis),
      );
      if (handle.kind === 'plane' && !drag.startPlanePoint) return false;
      if (handle.kind === 'plane') {
        drag.startDistance = Math.hypot(
          ...drag.startPlanePoint.map((c, i) => c - centroid[i]),
        );
      }
      if (handle.kind === 'ring') {
        // Screen-angle fallback for views where the ring plane is
        // edge-on to the ray (ortho side views of a ring).
        const centre = this.view.project(new THREE.Vector3(...centroid));
        drag.centreScreen = centre;
        drag.startScreenAngle = Math.atan2(
          -(ray.py - centre.y), ray.px - centre.x,
        );
        const toCamera = this.rig.camera.position.clone()
          .sub(new THREE.Vector3(...centroid)).normalize();
        drag.screenSign = Math.sign(
          toCamera.dot(new THREE.Vector3(...axisVector(handle.axis))),
        ) || 1;
      }
    } else if (handle.kind === 'center' && store.gizmoMode === 'move') {
      const normal = new THREE.Vector3();
      this.rig.camera.getWorldDirection(normal);
      drag.planeNormal = normal.toArray();
      drag.startPlanePoint = rayPlanePoint(
        ray.origin, ray.dir, centroid, drag.planeNormal,
      );
      if (!drag.startPlanePoint) return false;
    }
    this.drag = drag;
    this.view.setGizmoActive(handle.id);
    this.view.setHover(null);
    store.setStatus(this.gizmoHandleLabel(handle));
    return true;
  }

  // Total drag amount from drag start: { delta } for move,
  // { degrees } for rotate, { factor } for scale. Snapping follows
  // the grid toggle: move = vertex-based grid snap (nearest vertex
  // to a grid point/plane, centroid fallback), rotate = 15°,
  // scale = 0.1. Shift during a move drag alignment-snaps first:
  // per drag axis, any dragged vertex clicks into exact
  // coordinate alignment with a visible source vertex
  // (drag-snap.js solveAlignmentSnap); axes with no alignment in
  // range fall back to grid snap / free, so releasing Shift
  // mid-drag returns to the ordinary behaviour live.
  gizmoDragTotal(event) {
    const { drag, store } = this;
    const { handle, centroid } = drag;
    const ray = this.rayFromEvent(event);
    const snap = store.grid.snap;
    if (drag.mode === 'move') {
      let delta = [0, 0, 0];
      let axes;
      if (handle.kind === 'axis') {
        const param = rayAxisParam(
          ray.origin, ray.dir, centroid, axisVector(handle.axis),
        );
        if (param === null) return null;
        delta[handle.axis] = param - drag.startParam;
        axes = [handle.axis];
      } else {
        const normal = handle.kind === 'plane'
          ? axisVector(handle.axis) : drag.planeNormal;
        const point = rayPlanePoint(ray.origin, ray.dir, centroid, normal);
        if (!point) return null;
        delta = point.map((c, i) => c - drag.startPlanePoint[i]);
        if (handle.kind === 'plane') delta[handle.axis] = 0;
        axes = handle.kind === 'plane'
          ? handle.axes
          : (this.rig.isOrtho
            ? [this.rig.def.uAxis, this.rig.def.vAxis] : [0, 1, 2]);
      }
      drag.alignmentSnap = null;
      let alignedAxes = new Set();
      if (event.shiftKey) {
        const aligned = this.solveShiftAlignment({
          draggedCandidates: drag.snapCandidates,
          draggedEdges: drag.draggedEdges,
          sources: drag.alignmentSources,
          sourceEdges: drag.alignmentSourceEdges,
          axes,
          delta,
          focus: centroid,
        });
        delta = aligned.delta;
        alignedAxes = aligned.claimedAxes;
        if (aligned.alignments.length) {
          drag.alignmentSnap = aligned.alignments;
        }
      }
      // Grid snap only the axes alignment didn't claim.
      const gridAxes = axes.filter((axis) => !alignedAxes.has(axis));
      if (snap && gridAxes.length) {
        const beforeGrid = delta;
        const solved = solveDragSnap({
          candidates: drag.snapCandidates,
          delta,
          axes: gridAxes,
          cell: store.grid.cell,
          tieDepth: this.dragSnapTieDepth(),
        });
        delta = solved.delta;
        drag.snap = solved.snap;
        // Grid correction on the unaligned axes shifts the
        // alignment marker spots too (aligned coordinates are
        // untouched — grid axes are disjoint).
        const shift = delta.map((c, i) => c - beforeGrid[i]);
        for (const alignment of drag.alignmentSnap ?? []) {
          alignment.dragged.point = alignment.dragged.point.map(
            (c, i) => c + shift[i],
          );
        }
      } else drag.snap = null;
      store.setGizmoAlignmentSnap(drag.alignmentSnap);
      return { delta };
    }
    if (drag.mode === 'rotate') {
      const point = rayPlanePoint(
        ray.origin, ray.dir, centroid, axisVector(handle.axis),
      );
      let degrees = point && drag.startPlanePoint
        ? rotationAngleDelta(centroid, handle.axis, drag.startPlanePoint, point)
        : null;
      if (degrees === null) {
        const angle = Math.atan2(
          -(ray.py - drag.centreScreen.y), ray.px - drag.centreScreen.x,
        );
        degrees = (angle - drag.startScreenAngle)
          * drag.screenSign * 180 / Math.PI;
      }
      // Unwrap past ±180° so long drags keep winding.
      while (degrees - drag.rawDegrees > 180) degrees -= 360;
      while (degrees - drag.rawDegrees < -180) degrees += 360;
      drag.rawDegrees = degrees;
      // Shift = fine (1°) where alignment has no meaning;
      // otherwise the Snap toggle's 15° increment.
      if (event.shiftKey) degrees = snapValue(degrees, 1);
      else if (snap) degrees = snapValue(degrees, 15);
      return { degrees };
    }
    // scale
    let factor;
    if (handle.kind === 'axis') {
      const param = rayAxisParam(
        ray.origin, ray.dir, centroid, axisVector(handle.axis),
      );
      if (param === null) return null;
      factor = scaleFactorFromDistances(drag.startParam, param);
    } else if (handle.kind === 'plane') {
      const point = rayPlanePoint(
        ray.origin, ray.dir, centroid, axisVector(handle.axis),
      );
      if (!point) return null;
      factor = scaleFactorFromDistances(
        drag.startDistance,
        Math.hypot(...point.map((c, i) => c - centroid[i])),
      );
    } else {
      factor = Math.exp((drag.startY - event.clientY) / 120);
    }
    if (factor === null) return null;
    if (event.shiftKey) factor = Math.max(0.01, snapValue(factor, 0.01));
    else if (snap) factor = Math.max(0.1, snapValue(factor, 0.1));
    return { factor };
  }

  onGizmoDragMove(event, { force = false } = {}) {
    const { drag, store } = this;
    drag.lastPointer = { clientX: event.clientX, clientY: event.clientY };
    drag.shiftKey = Boolean(event.shiftKey);
    if (!force && !drag.moved
      && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) {
      return;
    }
    const total = this.gizmoDragTotal(event);
    if (!total) return;
    let step = null;
    let status = null;
    const label = this.gizmoHandleLabel(drag.handle);
    if (drag.mode === 'move') {
      const delta = total.delta.map((c, i) => c - drag.appliedDelta[i]);
      if (delta.some((c) => c !== 0)) {
        step = { kind: 'move', delta, centroid: drag.centroid };
        drag.appliedDelta = total.delta;
      }
      status = `${label} Δ ${fmt(total.delta[0], store.unitSystem)}, `
        + `${fmt(total.delta[1], store.unitSystem)}, ${fmt(total.delta[2], store.unitSystem)}${deltaUnit(store.unitSystem)}`
        + alignmentSnapStatus(drag.alignmentSnap)
        + this.dragSnapStatus(drag.snap);
      this.showDragSnapMarker(drag.snap);
    } else if (drag.mode === 'rotate') {
      const degrees = total.degrees - drag.appliedDegrees;
      if (degrees !== 0) {
        step = {
          kind: 'rotate', axis: drag.handle.axis, degrees,
          centroid: drag.centroid,
        };
        drag.appliedDegrees = total.degrees;
      }
      status = `${label} ${Math.round(total.degrees * 10) / 10}°`;
    } else {
      const factor = total.factor / drag.appliedFactor;
      if (factor !== 1) {
        const axes = drag.handle.kind === 'axis'
          ? [drag.handle.axis]
          : drag.handle.kind === 'plane' ? drag.handle.axes : [0, 1, 2];
        step = {
          kind: 'scale', axes, factor, centroid: drag.centroid,
        };
        drag.appliedFactor = total.factor;
      }
      status = `${label} ×${total.factor.toFixed(2)}`;
    }
    if (step) {
      if (!drag.historyBegun) {
        store.beginHistory();
        drag.historyBegun = true;
      }
      if (store.applyGizmoTransform(step)) drag.moved = true;
    }
    if (status) store.setStatus(status);
  }

  cancelGizmoDrag() {
    const { drag, store } = this;
    if (drag?.type !== 'gizmo') return;
    if (drag.alignmentSnap?.length) {
      store.recordDiagnostic('Move gizmo', 'cancelled',
        `alignment snap${alignmentSnapStatus(drag.alignmentSnap)}`);
    }
    store.cancelGizmoDrag(drag.snapshot, drag.historyBegun);
    store.setGizmoAlignmentSnap(null);
    this.clearDragSnapMarker();
    this.view.setGizmoActive(null);
    this.drag = null;
    store.setStatus('Gizmo drag cancelled');
  }

  // --- custom pivot marker drag ----------------------------------------------
  // Dragging the magenta pivot marker moves the pivot in the
  // pane's drag plane (ortho view axes; Perspective ground plane
  // through the pivot, like object drags). Snapping (pivot.js):
  // exact vertex snap within 14px wins, then Shift alignment to
  // a visible vertex coordinate, then grid. No undo step — the
  // pivot is editor state persisted with the layout.
  tryStartPivotDrag(event) {
    const { store } = this;
    if (!store.pivot.enabled || store.cleaveArmed || store.insetArmed) {
      return false;
    }
    const { px, py } = this.view.ndcFromEvent(event);
    const layout = this.view.pickPivot(px, py);
    if (!layout) return false;
    const start = [...layout.point];
    const drag = {
      type: 'pivot',
      start,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      snap: null,
      shiftKey: Boolean(event.shiftKey),
      lastPointer: null,
      axes: this.rig.isOrtho
        ? [this.rig.def.uAxis, this.rig.def.vAxis] : [0, 2],
      // Visible vertices for vertex/alignment snap, snapshotted
      // (the scene doesn't change during a pivot drag).
      sources: this.alignmentSourceVertices([]),
      axisPixelsPerMetre: [0, 1, 2].map((axis) => {
        const a = this.view.project(new THREE.Vector3(...start));
        const b = this.view.project(new THREE.Vector3(
          ...start.map((c, i) => c + (i === axis ? 1 : 0)),
        ));
        return Math.hypot(b.x - a.x, b.y - a.y);
      }),
      plane: this.rig.isOrtho ? null
        : new THREE.Plane(new THREE.Vector3(0, 1, 0), -start[1]),
      planeStart: null,
    };
    if (drag.plane) {
      drag.planeStart = this.rayPlanePoint(event, drag.plane);
      if (!drag.planeStart) return false;
    }
    this.drag = drag;
    store.setPivotHot(true);
    this.view.setHover(null);
    this.hoverCandidate = null;
    this.applyCursor();
    store.setStatus(
      `Pivot ${fmtVec(start, store.unitSystem)} — drag to move (Shift aligns to a vertex)`,
    );
    return true;
  }

  onPivotDragMove(event, { force = false } = {}) {
    const { drag, store } = this;
    drag.lastPointer = { clientX: event.clientX, clientY: event.clientY };
    drag.shiftKey = Boolean(event.shiftKey);
    if (!force && !drag.moved
      && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 3) {
      return;
    }
    let delta;
    if (this.rig.isOrtho) {
      delta = this.rig.screenDeltaToWorld(
        event.clientX - drag.startX, event.clientY - drag.startY,
        this.view.height,
      ).toArray();
    } else {
      const point = this.rayPlanePoint(event, drag.plane);
      if (!point || !drag.planeStart) return;
      delta = point.sub(drag.planeStart).toArray();
      delta[1] = 0;
    }
    const { px, py } = this.view.ndcFromEvent(event);
    const vertexCandidates = drag.sources.map((source) => {
      const screen = this.view.project(new THREE.Vector3(...source.point));
      return {
        ...source,
        screenDistancePx: screen.behind
          ? Infinity
          : Math.hypot(px - screen.x, py - screen.y),
      };
    });
    const { point, snap } = resolvePivotDrag({
      start: drag.start,
      delta,
      axes: drag.axes,
      cell: store.grid.cell,
      snap: store.grid.snap,
      shiftKey: event.shiftKey,
      vertexCandidates,
      alignmentSources: drag.sources,
      pixelsPerMetre: drag.axisPixelsPerMetre,
    });
    drag.snap = snap;
    drag.moved = true;
    store.setPivot({ enabled: true, point });
    store.setGizmoAlignmentSnap(snap?.alignments ?? null);
    this.showDragSnapMarker(snap);
    store.setStatus(
      `Pivot ${fmtVec(point, store.unitSystem)}`
      + (snap?.kind === 'vertex' ? ` · Snap ${snap.label}` : '')
      + alignmentSnapStatus(snap?.alignments)
      + (snap?.kind === 'grid' ? ' · Snap grid' : ''),
    );
  }

  refreshPivotShiftSnap(shiftKey) {
    const { drag } = this;
    if (drag?.type !== 'pivot') return;
    if (drag.shiftKey === shiftKey || !drag.lastPointer) return;
    drag.shiftKey = shiftKey;
    this.onPivotDragMove(
      { ...drag.lastPointer, shiftKey }, { force: true },
    );
  }

  cancelPivotDrag() {
    const { drag, store } = this;
    if (drag?.type !== 'pivot') return;
    store.setPivot({ enabled: true, point: drag.start });
    store.setGizmoAlignmentSnap(null);
    store.setPivotHot(false);
    this.clearDragSnapMarker();
    this.drag = null;
    this.applyCursor();
    store.setStatus('Pivot drag cancelled');
  }

  onPointerDown(event) {
    this.hooks.onActivate?.();
    this.el.setPointerCapture(event.pointerId);
    if (this.store.insetArmed && event.button === 2 && !event.shiftKey) {
      this.store.cancelInset();
      this.store.setStatus('Inset cancelled');
      return;
    }
    if (event.button === 2 && !event.shiftKey && this.store.cleaveArmed) {
      this.store.disarmCleave();
      this.store.setStatus('Cleave cancelled');
      return;
    }
    // Navigation: middle/right-drag or Space/Alt+left-drag. Ortho
    // panes pan; Perspective orbits, and Shift turns the same drag
    // into a pan (Shift+right/middle, Shift+Space/Alt+left).
    // Exception: while cleave is armed in an ortho pane, Alt+left
    // is the edge-intersection snap, not a pan — Space/middle/
    // right still navigate.
    const cleaveAltSnap = this.store.cleaveArmed && this.rig.isOrtho
      && event.button === 0 && event.altKey && !this.spaceDown;
    const navigate = cleaveAltSnap ? null : navigationDragType({
      isOrtho: this.rig.isOrtho,
      button: event.button,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      spaceDown: this.spaceDown,
    });
    if (navigate) {
      this.pickCycle.reset(); // camera is about to move
      this.drag = {
        type: navigate,
        lastX: event.clientX,
        lastY: event.clientY,
      };
      this.applyCursor();
      return;
    }
    if (event.button !== 0) return;

    // Armed inset: click commits the preview (dragging the mouse
    // beforehand adjusted the amount). Navigation (middle/right/
    // Space/Alt) above still works while armed.
    if (this.store.insetArmed) {
      this.store.commitInset();
      return;
    }

    // Ctrl/Cmd+click drills into groups (picking.js): the press
    // belongs to picking, so pivot/face-arrow/gizmo handles under
    // the cursor don't intercept it.
    const drill = isGroupDrillModifier(event);

    // Pivot marker: dragging it moves the custom pivot. It wins
    // over picking/face-arrow, except Move/Scale gizmo handles
    // (checked below, then the marker is the fallback) — the
    // Scale centre sits on the pivot, and uniform scale must
    // stay reachable there. Rotate rings never cover the centre.
    if (!drill && !['move', 'scale'].includes(this.store.gizmoMode)
      && this.tryStartPivotDrag(event)) return;

    // Face arrow: drag along the face normal to translate the
    // selected face(s) (Face mode, no other tool). It takes
    // precedence over element picking/marquee at the centroid,
    // but Shift bypasses it so shift-click/marquee selection
    // still works through the arrow. Navigation above wins first;
    // the gizmo hides the arrow while a gizmo tool is active.
    if (!drill && !this.store.gizmoMode && !this.store.cleaveArmed
      && !event.shiftKey) {
      const { px, py } = this.view.ndcFromEvent(event);
      const arrow = this.view.pickFaceArrow(px, py);
      if (arrow) {
        const ray = this.rayFromEvent(event);
        // arrow.normal is a plain [x, y, z] array (three-view
        // keeps its Vector3 copy separate for drawing). Null
        // startParam = normal pointing at the camera: the drag
        // then runs on vertical screen travel instead of refusing.
        const startParam = rayAxisParam(
          ray.origin, ray.dir, arrow.centroid, arrow.normal,
        );
        if (!this.store.beginFaceArrowDrag()) {
          this.store.setStatus('Face arrow unavailable for this selection');
          this.store.recordDiagnostic('Face arrow', 'refused',
            'arrow drag could not begin for the current selection/tool state');
          return;
        }
        this.drag = {
          type: 'face-arrow',
          centroid: arrow.centroid,
          normal: arrow.normal,
          startParam,
          metresPerPixel: arrow.metresPerPixel,
          startX: event.clientX,
          startY: event.clientY,
          moved: false,
          rawDistance: 0,
        };
        this.view.setFaceArrowHover(true);
        this.view.setHover(null);
        this.hoverCandidate = null;
        this.applyCursor();
        this.store.setStatus(startParam === null
          ? 'Move face — drag up/down along the normal'
          : 'Move face — drag along the arrow');
        return;
      }
    }

    // Transform gizmo handles take precedence over element/object
    // picking; clicking elsewhere still selects normally (the
    // gizmo follows the new selection).
    if (!drill && this.store.gizmoMode && !this.store.cleaveArmed) {
      const { px, py } = this.view.ndcFromEvent(event);
      const handle = this.view.pickGizmoHandle(px, py);
      if (handle && this.startGizmoDrag(event, handle)) return;
      if (handle) return; // handle refused (axis at camera): no fall-through
    }

    // Pivot marker fallback after Move/Scale handles missed.
    if (!drill && this.tryStartPivotDrag(event)) return;

    // Cleave armed: clicks belong to the tool, not selection/move.
    // Face mode is two-point and works in every pane (the ghost
    // rides the nearest visible edge, Perspective included);
    // Object mode drags JED's cut line and needs an ortho pane
    // (grid aligned to the view), refusing in Perspective while
    // staying armed. Escape / right-click cancels.
    if (this.store.cleaveArmed) {
      const { px, py } = this.view.ndcFromEvent(event);
      if (this.store.mode === 'face') {
        this.cleavePointer = {
          px, py, shiftKey: event.shiftKey, altKey: event.altKey,
        };
        const ghost = this.faceCleaveGhost(
          px, py, event.shiftKey, event.altKey,
        );
        if (!ghost) {
          this.publishFaceCleaveGhost(null);
          this.store.setStatus('Cleave: no visible edge of the face here');
          return;
        }
        this.cleaveGhost = ghost;
        this.store.setCleaveGhost(ghost);
        this.store.placeFaceCleavePoint(ghost);
        // After placing, ghost + dotted line show from the placed
        // point; after a split the tool disarms and hides; after
        // a refusal the first point stays and the ghost remains.
        if (this.store.cleaveArmed) {
          this.renderFaceCleaveOverlay();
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
      this.objectCleavePointer = {
        px, py, shiftKey: event.shiftKey, altKey: event.altKey,
      };
      this.store.setCleaveObjectPreview(null);
      this.drag = {
        type: 'cleave',
        startPx: px,
        startPy: py,
        px,
        py,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
      };
      // Start dot (snapped) + end dot under the cursor, in
      // every pane, from the first press.
      this.publishObjectCleaveDrag();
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
        drill,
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
      // move as a unit — unless Ctrl/Cmd drills into the group
      // and targets the item beneath the pointer itself, however
      // deeply nested. Ctrl+Shift is the additive form.
      const targetId = pickTargetNodeId(hit, {
        drill,
        rootId: store.rootAncestorOf(hit.nodeId),
      });
      if (event.shiftKey) {
        if (store.selection.nodes.includes(targetId)) {
          pendingToggleOff = targetId; // toggle only if this stays a click
          store.addNodeToSelection(targetId);
        } else if (store.isInSelection(targetId)) {
          // Additive drill into a selected group: normalization
          // can't hold group + child, so the group is replaced
          // by the drilled item (other selections stay).
          store.toggleNode(targetId);
        } else {
          store.addNodeToSelection(targetId);
        }
        dragTarget = {
          type: 'nodes',
          ids: this.draggableIds(store.selection.nodes),
          anchor: hit.point,
        };
      } else if (drill
        ? store.selection.nodes.includes(targetId)
        : store.isInSelection(hit.nodeId)) {
        // Press on an already-selected item keeps the set for the
        // drag. A plain press inside a selected group drags the
        // group; a drill press only keeps the set when the
        // drilled item itself is selected, else it replaces the
        // group selection with the item.
        dragTarget = {
          type: 'nodes',
          ids: this.draggableIds(store.selection.nodes),
          anchor: hit.point,
        };
      } else {
        store.selectNodes([targetId]);
        dragTarget = { type: 'nodes', ids: [targetId], anchor: hit.point };
      }
    }

    // Never start a drag with nothing to drag.
    if ((dragTarget.type === 'nodes' && !dragTarget.ids.length)
      || (dragTarget.type === 'vertices' && !dragTarget.targets.length)) {
      this.drag = null;
      return;
    }

    // Node drags anchor on the node's own origin, not the clicked
    // point; snapping itself is vertex-based (candidates captured
    // at drag start, centroid fallback — drag-snap.js).
    if (dragTarget.type === 'nodes' && dragTarget.ids.length) {
      dragTarget.anchor = new THREE.Vector3(
        ...worldPosition(store.scene, dragTarget.ids[0]),
      );
    }
    dragTarget.snapCandidates = dragTarget.type === 'nodes'
      ? snapCandidatesForNodes(store.scene, dragTarget.ids)
      : snapCandidatesForTargets(store.scene, dragTarget.targets);
    // Shift alignment snapshot (vertex + edge-line sources),
    // stable while the dragged geometry moves through it —
    // same rule as the Move gizmo.
    dragTarget.draggedEdges = dragTarget.type === 'nodes'
      ? edgeCandidatesForNodes(store.scene, dragTarget.ids)
      : edgeCandidatesForTargets(store.scene, dragTarget.targets);
    dragTarget.alignmentSources = this.alignmentSourceVertices(
      dragTarget.snapCandidates,
    );
    dragTarget.alignmentSourceEdges = this.alignmentSourceEdgeList(
      dragTarget.draggedEdges,
    );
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
      shiftKey: Boolean(event.shiftKey),
      lastPointer: null,
      alignmentSnap: null,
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

  // World delta for the current drag. With snapping on, the raw
  // delta is corrected so the dragged selection's nearest vertex
  // lands on a grid intersection of the drag plane (ortho view
  // axes; Perspective node drags use the ground plane XZ).
  // Centroid is the fallback when no vertex is close. Perspective
  // element drags ride a camera-facing plane and stay unsnapped.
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
    drag.snap = null;
    drag.alignmentSnap = null;
    const axes = rig.isOrtho
      ? [rig.def.uAxis, rig.def.vAxis]
      : drag.type === 'nodes' ? [0, 2] : null;
    let claimedAxes = new Set();
    if (event.shiftKey) {
      // Shift alignment (vertex + edge-line), same as the Move
      // gizmo. Perspective element drags ride a camera-facing
      // plane: no world-axis vertex alignment there, but edge
      // lines still align within the view plane.
      const focus = drag.anchorStart.toArray();
      const view = this.alignmentView(focus);
      const aligned = this.solveShiftAlignment({
        draggedCandidates: drag.snapCandidates,
        draggedEdges: drag.draggedEdges ?? [],
        sources: drag.alignmentSources ?? [],
        sourceEdges: drag.alignmentSourceEdges ?? [],
        axes,
        correctionBasis: axes
          ? axes.map((axis) => axisVector(axis))
          : [view.viewRight, view.viewUp],
        delta: delta.toArray(),
        focus,
      });
      delta = new THREE.Vector3(...aligned.delta);
      claimedAxes = aligned.claimedAxes;
      if (aligned.alignments.length) {
        drag.alignmentSnap = aligned.alignments;
      }
      if (!rig.isOrtho && drag.type === 'nodes') delta.y = 0;
    }
    store.setGizmoAlignmentSnap(drag.alignmentSnap);
    if (store.grid.snap && axes) {
      const gridAxes = axes.filter((axis) => !claimedAxes.has(axis));
      if (gridAxes.length) {
        const solved = solveDragSnap({
          candidates: drag.snapCandidates,
          delta: delta.toArray(),
          axes: gridAxes,
          cell: store.grid.cell,
          tieDepth: this.dragSnapTieDepth(),
        });
        delta = new THREE.Vector3(...solved.delta);
        drag.snap = solved.snap;
        if (!rig.isOrtho) delta.y = 0;
      }
    }
    this.showDragSnapMarker(drag.snap);
    return delta;
  }

  onPointerMove(event) {
    const { drag, store } = this;
    if (!drag) {
      this.hoverPointer = {
        clientX: event.clientX, clientY: event.clientY,
      };
    }
    if (drag?.type === 'gizmo') {
      this.onGizmoDragMove(event);
      return;
    }
    if (drag?.type === 'pivot') {
      this.onPivotDragMove(event);
      return;
    }
    if (drag?.type === 'face-arrow') {
      const ray = this.rayFromEvent(event);
      const param = drag.startParam === null ? null : rayAxisParam(
        ray.origin, ray.dir, drag.centroid, drag.normal,
      );
      const rawDistance = faceArrowDragDistance({
        startParam: drag.startParam,
        param,
        startY: drag.startY,
        currentY: event.clientY,
        metresPerPixel: drag.metresPerPixel,
      });
      if (rawDistance === null) return;
      drag.rawDistance = rawDistance;
      const distance = snapFaceArrowDistance(
        drag.rawDistance, store.grid.cell, store.grid.snap, event.shiftKey,
      );
      if (Math.abs(distance) > 1e-9) drag.moved = true;
      store.setFaceArrowDragDistance(distance);
      return;
    }
    if (!drag) {
      if (store.insetArmed) {
        // Horizontal mouse travel from where this pane first saw
        // the armed tool sets the amount (right = deeper inset),
        // scaled by the pane's metres-per-pixel.
        if (!this.insetDrag) {
          this.insetDrag = {
            startX: event.clientX,
            baseAmount: store.insetArmed.amount,
          };
        }
        const scale = this.rig.isOrtho
          ? this.rig.metresPerPixel(this.view.height)
          : (2 * this.rig.orbitRadius * Math.tan(Math.PI / 8)) / this.view.height;
        store.setInsetAmount(
          this.insetDrag.baseAmount + (event.clientX - this.insetDrag.startX) * scale,
        );
        return;
      }
      // Ctrl/Cmd held: hover previews the drilled item, so
      // pivot/arrow/gizmo handles don't intercept the preview.
      const drill = isGroupDrillModifier(event);
      // Pivot marker hover (hot in every pane, grab cursor).
      if (!drill && store.pivot.enabled
        && !store.cleaveArmed && !store.insetArmed) {
        const { px, py } = this.view.ndcFromEvent(event);
        const overPivot = Boolean(this.view.pickPivot(px, py));
        store.setPivotHot(overPivot);
        if (overPivot && !['move', 'scale'].includes(store.gizmoMode)) {
          this.view.setHover(null);
          this.hoverCandidate = null;
          this.applyCursor({ overPivot: true });
          const label = 'Pivot — drag to move (Shift aligns to a vertex)';
          if (store.status !== label) store.setStatus(label);
          return;
        }
      } else store.setPivotHot(false);
      if (!drill && !store.gizmoMode && !store.cleaveArmed
        && !store.insetArmed && !event.shiftKey) {
        const { px, py } = this.view.ndcFromEvent(event);
        const arrow = this.view.pickFaceArrow(px, py);
        this.view.setFaceArrowHover(Boolean(arrow));
        if (arrow) {
          this.view.setHover(null);
          this.hoverCandidate = null;
          this.applyCursor({ overFaceArrow: true });
          const label = 'Move face — drag the arrow along the normal';
          if (store.status !== label) store.setStatus(label);
          return;
        }
      } else this.view.setFaceArrowHover(false);
      if (!drill && store.gizmoMode && !store.cleaveArmed) {
        const { px, py } = this.view.ndcFromEvent(event);
        const handle = this.view.pickGizmoHandle(px, py);
        this.view.setGizmoHover(handle?.id ?? null);
        if (handle) {
          this.view.setHover(null);
          this.hoverCandidate = null;
          this.applyCursor({ overGizmoHandle: true });
          const label = this.gizmoHandleLabel(handle);
          if (store.status !== label) store.setStatus(label);
          return;
        }
      }
      if (store.cleaveArmed) {
        this.applyCursor();
        if (store.mode === 'face') {
          const { px, py } = this.view.ndcFromEvent(event);
          this.cleavePointer = {
            px, py, shiftKey: event.shiftKey, altKey: event.altKey,
          };
          this.publishFaceCleaveGhost(
            this.faceCleaveGhost(px, py, event.shiftKey, event.altKey),
          );
        } else if (store.mode === 'object' && this.rig.isOrtho) {
          // Hover dot: where the cleave would begin, snapped to
          // a vertex / edge midpoint / grid under the cursor.
          const { px, py } = this.view.ndcFromEvent(event);
          this.publishObjectCleavePreview(px, py, event.shiftKey, event.altKey);
        }
        return;
      }
      // Hover highlight. Wandering off the click spot ends any
      // click cycle in progress.
      const { px, py } = this.view.ndcFromEvent(event);
      this.pickCycle.invalidateIfMoved(px, py);
      if (drill) this.view.setGizmoHover(null);
      const hit = this.pickAt(event);
      this.hoverCandidate = hit && hit.kind !== 'object'
        ? {
          candidate: hit, key: elementKey(hit), x: px, y: py, mode: store.mode,
        }
        : null;
      // Pre-highlight whatever a click would select — element,
      // whole object/reference, or (plain hover over a grouped
      // item) its top-level group; Ctrl/Cmd previews the drilled
      // item itself.
      this.view.setHover(hoverHitForPick(hit, {
        drill,
        rootId: hit ? store.rootAncestorOf(hit.nodeId) : null,
      }));
      this.applyCursor({ hoverKind: hit?.kind ?? null });
      return;
    }
    // Any drag ends the hover pre-highlight; the cursor names
    // the drag instead.
    if (this.view.hover) this.view.setHover(null);
    this.applyCursor();
    if (drag.type === 'cleave') {
      const { px, py } = this.view.ndcFromEvent(event);
      drag.px = px;
      drag.py = py;
      drag.shiftKey = event.shiftKey;
      drag.altKey = event.altKey;
      this.objectCleavePointer = {
        px, py, shiftKey: event.shiftKey, altKey: event.altKey,
      };
      this.publishObjectCleaveDrag();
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
      this.notifyCameraChange();
      this.refreshFaceCleaveOverlay();
      this.refreshObjectCleave();
      return;
    }
    if (drag.type === 'orbit') {
      this.rig.orbit(event.clientX - drag.lastX, event.clientY - drag.lastY);
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      this.view.requestRender();
      this.notifyCameraChange();
      this.refreshFaceCleaveOverlay();
      this.refreshObjectCleave();
      return;
    }

    // Editing drag (nodes or vertices).
    drag.lastPointer = { clientX: event.clientX, clientY: event.clientY };
    drag.shiftKey = Boolean(event.shiftKey);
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
          `${store.scene.nodes[first].name}${extra} at ${fmtVec(pos, store.unitSystem)} `
          + `(Δ ${fmt(delta.x, store.unitSystem)}, ${fmt(delta.y, store.unitSystem)}, ${fmt(delta.z, store.unitSystem)})`
          + alignmentSnapStatus(drag.alignmentSnap)
          + this.dragSnapStatus(drag.snap),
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
        `${what} at ${fmtVec(anchorNow.toArray(), store.unitSystem)} `
        + `(Δ ${fmt(delta.x, store.unitSystem)}, ${fmt(delta.y, store.unitSystem)}, ${fmt(delta.z, store.unitSystem)})`
        + alignmentSnapStatus(drag.alignmentSnap)
        + this.dragSnapStatus(drag.snap),
      );
    }
    this.view.rebuild();
  }

  onPointerUp(event) {
    const { drag, store } = this;
    if (drag?.type === 'pan' || drag?.type === 'orbit') {
      this.drag = null;
      this.applyCursor();
      return;
    }
    if (drag?.type === 'gizmo') {
      // Final re-snap at the release pixel/Shift state, so the
      // committed delta matches the markers shown.
      if (drag.mode === 'move' && drag.lastPointer && event) {
        this.onGizmoDragMove(event, { force: true });
      }
      this.clearDragSnapMarker();
      store.setGizmoAlignmentSnap(null);
      this.view.setGizmoActive(null);
      if (drag.moved) {
        store.commitGizmoDrag(); // autosave from the final state
        if (drag.alignmentSnap?.length) {
          store.recordDiagnostic('Move gizmo', 'success',
            `${this.gizmoHandleLabel(drag.handle)} Δ `
            + `${fmt(drag.appliedDelta[0], store.unitSystem)}, ${fmt(drag.appliedDelta[1], store.unitSystem)}, `
            + `${fmt(drag.appliedDelta[2], store.unitSystem)}${deltaUnit(store.unitSystem)}`
            + alignmentSnapStatus(drag.alignmentSnap));
        }
        store.setStatus(
          `${{ move: 'Move', rotate: 'Rotate', scale: 'Scale' }[drag.mode]}`
          + ' gizmo — drag a handle (Q for select)',
        );
      }
      this.drag = null;
      return;
    }
    if (drag?.type === 'pivot') {
      if (drag.lastPointer && event) {
        this.onPivotDragMove(event, { force: true });
      }
      this.clearDragSnapMarker();
      store.setGizmoAlignmentSnap(null);
      store.setPivotHot(false);
      this.applyCursor();
      if (drag.moved) {
        store.recordDiagnostic('Set pivot', 'success',
          `pivot dragged to ${fmtVec(store.pivot.point, store.unitSystem)}`
          + (drag.snap ? ` (snap: ${drag.snap.kind} ${drag.snap.label})` : ''));
        store.setStatus(
          `Pivot ${fmtVec(store.pivot.point, store.unitSystem)} — Rotate/Scale act about it`,
        );
      }
      this.drag = null;
      return;
    }
    if (drag?.type === 'face-arrow') {
      this.view.setFaceArrowHover(false);
      this.applyCursor();
      if (drag.moved) store.commitFaceArrowDrag();
      else {
        store.cancelFaceArrowDrag();
        const increment = faceArrowSnapIncrement(store.grid.cell);
        const snappedToZero = store.grid.snap
          && Math.abs(drag.rawDistance ?? 0) > 1e-9;
        store.setStatus(snappedToZero
          ? `Face arrow: drag further (snap ${store.lengthText(increment)}) or turn Snap off`
          : 'Move face — drag the arrow along the normal');
        if (snappedToZero) {
          store.recordDiagnostic('Face arrow', 'refused',
            `drag ${store.lengthText(drag.rawDistance)} snapped to zero `
            + `at ${store.lengthText(increment)} increment`);
        }
      }
      this.drag = null;
      return;
    }
    if (drag?.type === 'cleave') {
      // Final re-snap at the release pixel/Shift/Alt state, then
      // cut through exactly the snapped start/end dots shown.
      if (event) {
        const { px, py } = this.view.ndcFromEvent(event);
        drag.px = px;
        drag.py = py;
        drag.shiftKey = event.shiftKey;
        drag.altKey = event.altKey;
      }
      this.publishObjectCleaveDrag();
      const { startEndpoint, endEndpoint } = drag;
      const lengthPx = Math.hypot(drag.px - drag.startPx, drag.py - drag.startPy);
      this.clearCleaveOverlay();
      if (!store.cleaveArmed || !startEndpoint || !endEndpoint) {
        // Cancelled mid-drag (Escape/right-click): no cut.
      } else if (lengthPx < 4) {
        store.disarmCleave();
        store.setStatus('Cleave cancelled');
      } else {
        const outDir = new THREE.Vector3(...this.rig.def.u)
          .cross(new THREE.Vector3(...this.rig.def.v)).toArray();
        store.cleaveWithPlane(cleavePlaneFromLine(
          startEndpoint.world, endEndpoint.world, outDir,
        ), {
          start: startEndpoint,
          end: endEndpoint,
          view: this.rig.view,
        });
      }
      this.drag = null;
      return;
    }
    if (drag?.type === 'marquee') {
      this.marqueeEl.hidden = true;
      if (drag.active) {
        const result = this.view.marqueeSelect(drag.rect, store.mode);
        if (result.nodeIds && !drag.drill) {
          // Plain marquee promotes swept items to their top-level
          // groups; a Ctrl/Cmd marquee keeps the drilled items.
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
        // silently became an object selection. Ctrl/Cmd selects
        // the drilled object itself instead of its group;
        // Ctrl+Shift adds it (drilling out of a selected group).
        const targetId = pickTargetNodeId(drag.hit, {
          drill: drag.drill,
          rootId: store.rootAncestorOf(drag.hit.nodeId),
        });
        if (drag.shiftKey) {
          if (store.isInSelection(targetId)
            && !store.selection.nodes.includes(targetId)) {
            store.toggleNode(targetId);
          } else {
            store.addNodeToSelection(targetId);
          }
        } else store.selectNodes([targetId]);
        const name = store.scene.nodes[targetId]?.name ?? 'Object';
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
    this.clearDragSnapMarker();
    store.setGizmoAlignmentSnap(null);
    this.drag = null;
  }

  // --- keyboard -------------------------------------------------------------------
  onKeyDown(event) {
    // Ctrl/Cmd toggles the group-drill hover preview in the
    // HOVERED pane, which may not be the active pane.
    if (event.key === 'Control' || event.key === 'Meta') {
      this.refreshDrillHover(event);
      return;
    }
    // Shift toggles cleave snapping in the HOVERED pane, which
    // may not be the active pane (hover doesn't activate it).
    if (event.key === 'Shift' && this.cleavePointer) {
      this.cleavePointer.shiftKey = true;
      this.refreshFaceCleaveOverlay();
      return;
    }
    if (event.key === 'Shift' && this.objectCleavePointer) {
      this.objectCleavePointer.shiftKey = true;
      this.refreshObjectCleave();
      return;
    }
    // Alt toggles edge-intersection snap live under a stationary
    // cursor (hover or mid object-cleave drag), like Shift.
    if (event.key === 'Alt' && this.cleavePointer) {
      event.preventDefault();
      this.cleavePointer.altKey = true;
      this.refreshFaceCleaveOverlay();
      return;
    }
    if (event.key === 'Alt' && this.objectCleavePointer) {
      event.preventDefault();
      this.objectCleavePointer.altKey = true;
      this.refreshObjectCleave();
      return;
    }
    // Shift pressed mid Move-gizmo drag engages alignment snap
    // live in the dragging pane.
    if (event.key === 'Shift' && this.drag?.type === 'gizmo') {
      this.refreshGizmoShiftSnap(true);
      return;
    }
    if (event.key === 'Shift' && this.drag?.type === 'pivot') {
      this.refreshPivotShiftSnap(true);
      return;
    }
    if (event.key === 'Shift'
      && ['nodes', 'vertices'].includes(this.drag?.type)) {
      this.refreshDragShiftSnap(true);
      return;
    }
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

    if (event.code === 'Space') {
      this.spaceDown = true;
      this.applyCursor();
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
    if (event.altKey && !event.ctrlKey && !event.metaKey && key === 'd') {
      event.preventDefault();
      store.duplicateLinkedSelected();
      return;
    }
    // Alt+I toggles the isolated view (I alone is Inset). The
    // app hook snapshots/restores pane cameras + layout and
    // frames the active pane; standalone, toggle + frame here.
    if (event.altKey && !event.ctrlKey && !event.metaKey && key === 'i') {
      event.preventDefault();
      if (this.hooks.onToggleIsolation) this.hooks.onToggleIsolation();
      else if (store.toggleIsolation() && store.isolation) {
        this.frame({ announce: false });
      }
      return;
    }
    // Alt+W toggles Walkthrough (W alone is the Move gizmo).
    // modeler-app's capture handler normally takes this first;
    // the hook keeps standalone controllers consistent.
    if (event.altKey && !event.ctrlKey && !event.metaKey && key === 'w') {
      event.preventDefault();
      this.hooks.onToggleWalkthrough?.();
      return;
    }
    // Texture copy/paste: Ctrl+Shift+C/V (plain Ctrl+C/V stay
    // free for the browser; no other binding uses these).
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'c') {
      event.preventDefault();
      store.copyTexture();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && key === 'v') {
      event.preventDefault();
      store.pasteTexture();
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
      // F2 renames the single selected node in the outliner.
      case 'f2':
        event.preventDefault();
        store.requestRenameSelected();
        break;
      case 'o': store.setMode('object'); break;
      case 'v': store.setMode('vertex'); break;
      case 'e': store.setMode('edge'); break;
      case 'a': store.setMode('face'); break;
      // Transform gizmo (E is Edge mode, so Rotate is R and
      // Scale is T rather than Maya's W/E/R cluster).
      case 'q': store.setGizmoMode(null); break;
      case 'w': store.setGizmoMode('move'); break;
      case 'r': store.setGizmoMode('rotate'); break;
      case 't': store.setGizmoMode('scale'); break;
      // F frames; Shift+F creates a face from the selected
      // vertices / edge loop (Blender's F is taken by Frame here).
      case 'f':
        if (event.shiftKey) store.createFaceFromSelection();
        else this.frame();
        break;
      case 'b': store.addBox(); break;
      case 'p': store.addSphere(); break;
      case 'y': store.addCylinder(); break;
      case 'l': store.addPlane(); break;
      case 'k': store.addCircle(); break;
      case 'c': store.toggleCleave(); break;
      // N recalculates normals outside; Shift+N flips faces.
      case 'n':
        if (event.shiftKey) store.flipFacesSelected();
        else store.recalculateOutsideSelected();
        break;
      case 's': store.splitSelectedFace(); break;
      // J joins selected adjacent coplanar faces (Face mode);
      // no other J binding exists.
      case 'j': store.joinSelectedFaces(); break;
      case 'x': store.extrudeSelectedFace(); break;
      case 'i':
        if (store.insetArmed) store.commitInset();
        else store.armInset();
        break;
      case 'enter':
        if (store.insetArmed) store.commitInset();
        break;
      case 'delete':
      case 'backspace': store.deleteSelected(); break;
      case 'escape':
        if (this.drag?.type === 'face-arrow') {
          store.cancelFaceArrowDrag();
          this.view.setFaceArrowHover(false);
          this.applyCursor();
          this.drag = null;
          store.setStatus('Move face cancelled');
        } else if (store.insetArmed) {
          store.cancelInset();
          store.setStatus('Inset cancelled');
        } else if (this.drag?.type === 'pivot') {
          this.cancelPivotDrag(); // restores the pre-drag pivot
        } else if (this.drag?.type === 'gizmo') {
          this.cancelGizmoDrag(); // restores the pre-drag scene
        } else if (this.drag?.type === 'marquee' || this.drag?.type === 'cleave') {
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
        } else if (store.isolation && !store.gizmoMode) {
          // Escape exits isolation only once no drag/tool/gizmo
          // cancel is pending above; the app restores cameras.
          store.exitIsolation();
        } else if (store.gizmoMode) {
          store.setGizmoMode(null);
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
