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
  parentOf, translateNodeWorld, worldPosition, worldMatrix,
} from '../model/scene-model.js';
import { invert, transformDirection } from '../model/mat4.js';

const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
const fmtVec = ([x, y, z]) => `(${x.toFixed(2)}, ${y.toFixed(2)}, ${z.toFixed(2)})`;

export const MODE_HINTS = {
  object: 'Object mode',
  vertex: 'Vertex mode — active object only',
  edge: 'Edge mode',
  face: 'Face mode — S split · X extrude',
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

    viewportEl.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    viewportEl.addEventListener('pointermove', (e) => this.onPointerMove(e));
    viewportEl.addEventListener('pointerup', (e) => this.onPointerUp(e));
    viewportEl.addEventListener('pointercancel', () => { this.drag = null; });
    viewportEl.addEventListener('pointerleave', () => {
      if (!this.drag) this.view.setHover(null);
    });
    viewportEl.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    viewportEl.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') this.spaceDown = false;
    });
    // Losing focus mid-Space-drag must not leave pan stuck on.
    window.addEventListener('blur', () => { this.spaceDown = false; });
  }

  // --- navigation ---------------------------------------------------------------
  onWheel(event) {
    this.hooks.onActivate?.();
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0015);
    this.rig.zoom(factor, this.view.ndcFromEvent(event));
    this.view.rebuildGrid();
    this.view.rebuildOverlay();
    this.view.requestRender();
  }

  frame() {
    this.rig.frame(this.view.sceneBounds());
    this.view.rebuildGrid();
    this.view.requestRender();
  }

  // --- picking --------------------------------------------------------------------
  // What is under the cursor, interpreted for the current edit mode.
  pickAt(event) {
    const ndc = this.view.ndcFromEvent(event);
    const { mode } = this.store;
    if (mode === 'vertex') {
      const hit = this.view.pickVertex(ndc.px, ndc.py);
      if (hit) return { kind: 'vertex', nodeId: hit.nodeId, index: hit.index, point: hit.point };
    }
    if (mode === 'edge') {
      const hit = this.view.pickEdge(ndc.px, ndc.py);
      if (hit) {
        return {
          kind: 'edge', nodeId: hit.nodeId, a: hit.a, b: hit.b, point: hit.midpoint,
        };
      }
    }
    // Face mode in an ortho pane: an edge-on face (perpendicular to
    // the image plane, e.g. a cube's top face from the front)
    // projects to a sliver the raycast misses, so a cursor within a
    // few pixels of it wins over the raycast hit. Face-on picking
    // and perspective panes are untouched.
    if (mode === 'face' && this.rig.isOrtho) {
      const edgeOn = this.view.pickEdgeOnFace(ndc.px, ndc.py);
      if (edgeOn) {
        return {
          kind: 'face',
          nodeId: edgeOn.nodeId,
          index: edgeOn.faceIndex,
          point: edgeOn.point,
          edgeOn: true,
        };
      }
    }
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

  onPointerDown(event) {
    this.hooks.onActivate?.();
    this.el.setPointerCapture(event.pointerId);
    const navigate = event.button === 1 || event.button === 2
      || (event.button === 0 && (this.spaceDown || event.altKey));
    if (navigate) {
      this.drag = {
        type: this.rig.isOrtho ? 'pan' : 'orbit',
        lastX: event.clientX,
        lastY: event.clientY,
      };
      return;
    }
    if (event.button !== 0) return;

    const hit = this.pickAt(event);
    const { store } = this;
    if (!hit) {
      if (!event.shiftKey) store.clearSelection();
      this.drag = { type: 'maybe-pan', lastX: event.clientX, lastY: event.clientY };
      return;
    }

    // Apply selection for this click, then set up the potential drag.
    // Shift semantics: Shift+drag adds the hit object to the selection
    // (if not already there) and drags the whole selection together.
    // Shift-click (press + release without moving) on an already
    // selected object still toggles it off — but that toggle is
    // deferred to pointer-up, because toggling off at pointer-down
    // left an empty drag selection that crashed on the first move
    // (and made Shift+dragging a selected object impossible).
    let dragTarget = null;
    let pendingToggleOff = null;
    if (hit.kind === 'vertex') {
      store.selectElement('vertex', { nodeId: hit.nodeId, index: hit.index });
      dragTarget = { type: 'vertices', nodeId: hit.nodeId, indices: [hit.index], anchor: hit.point };
    } else if (hit.kind === 'edge') {
      store.selectElement('edge', { nodeId: hit.nodeId, a: hit.a, b: hit.b });
      dragTarget = { type: 'vertices', nodeId: hit.nodeId, indices: [hit.a, hit.b], anchor: hit.point };
    } else if (hit.kind === 'face' && !event.shiftKey) {
      store.selectElement('face', { nodeId: hit.nodeId, index: hit.index });
      dragTarget = { type: 'nodes', ids: [hit.nodeId], anchor: hit.point };
    } else {
      // Object mode (and Shift in Face mode): work with the top-level
      // ancestor so groups move as a unit.
      const rootId = store.rootAncestorOf(hit.nodeId);
      const faceElement = hit.kind === 'face'
        ? { kind: 'face', nodeId: hit.nodeId, index: hit.index }
        : null;
      if (event.shiftKey) {
        if (hit.kind === 'object' && store.selection.nodes.includes(rootId)) {
          pendingToggleOff = rootId; // toggle only if this stays a click
          store.addNodeToSelection(rootId); // clears any element selection
        } else {
          store.addNodeToSelection(rootId, faceElement);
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

    // Never start a node drag with nothing to drag (defence in depth:
    // an empty ids list used to crash the move handler's status line).
    if (dragTarget.type === 'nodes' && !dragTarget.ids.length) {
      this.drag = { type: 'maybe-pan', lastX: event.clientX, lastY: event.clientY };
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
      pendingToggleOff,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      historyBegun: false,
      appliedDelta: new THREE.Vector3(),
      anchorStart: dragTarget.anchor.clone(),
      nodeStarts: dragTarget.type === 'nodes'
        ? new Map(dragTarget.ids.map((id) => [id, worldPosition(store.scene, id)]))
        : null,
      vertexStarts: dragTarget.type === 'vertices'
        ? dragTarget.indices.map(
          (i) => [...store.scene.nodes[dragTarget.nodeId].mesh.vertices[i]],
        )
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
      // Hover highlight.
      const hit = this.pickAt(event);
      this.view.setHover(hit && hit.kind !== 'object' ? hit : null);
      this.el.style.cursor = hit ? 'grab' : 'default';
      return;
    }
    if (drag.type === 'pan' || drag.type === 'maybe-pan') {
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      if (drag.type === 'pan' || Math.hypot(dx, dy) > 0) {
        this.rig.pan(dx, dy, this.view.height);
        this.view.rebuildGrid();
        this.view.requestRender();
      }
      return;
    }
    if (drag.type === 'orbit') {
      this.rig.orbit(event.clientX - drag.lastX, event.clientY - drag.lastY);
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      this.view.requestRender();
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
      // World delta -> object-local delta (undo the object's world rotation).
      const inverse = invert(worldMatrix(store.scene, drag.nodeId));
      const localStep = transformDirection(inverse, step.toArray());
      store.mutateTransient((scene) => {
        const { vertices } = scene.nodes[drag.nodeId].mesh;
        for (const index of drag.indices) {
          vertices[index] = vertices[index].map((c, axis) => c + localStep[axis]);
        }
      });
      const anchorNow = drag.anchorStart.clone().add(delta);
      const what = drag.indices.length > 1 ? 'Edge' : 'Vertex';
      store.setStatus(
        `${what} at ${fmtVec(anchorNow.toArray())} `
        + `(Δ ${fmt(delta.x)}, ${fmt(delta.y)}, ${fmt(delta.z)})`,
      );
    }
    this.view.rebuild();
  }

  onPointerUp() {
    // A Shift-press on an already-selected object that never turned
    // into a drag is a Shift-click: toggle it out of the selection.
    // If it did move, the object stays selected (Shift+drag semantics).
    if (this.drag?.pendingToggleOff && !this.drag.moved) {
      this.store.toggleNode(this.drag.pendingToggleOff);
    }
    if (this.drag?.moved) this.store.setStatus(MODE_HINTS[this.store.mode]);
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
      case 'c': store.addCylinder(); break;
      case 's': store.splitSelectedFace(); break;
      case 'x': store.extrudeSelectedFace(); break;
      case 'delete':
      case 'backspace': store.deleteSelected(); break;
      case 'escape': store.clearSelection(); break;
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
