// Central application state + actions. The store owns the scene model,
// selection, edit mode, grid settings and the undo history. Reference
// images are scene nodes (kind 'reference', see src/model/reference.js),
// so they ride the same history/serialization as everything else.
// `view` is the ACTIVE pane's view type (the four panes themselves live
// in modeler-app; see src/view/layout.js). Components and the view
// subscribe to 'change' events whose detail.kind says what moved
// ('scene', 'selection', 'view', 'mode', 'grid', 'status', 'history',
// 'normals')
// so they can re-render cheaply.

import {
  createStarterScene, addBox, addSphere, addCylinder, addReference,
  groupNodes, ungroupNode, duplicateNode, deleteNode,
  translateNodeWorld, serializeScene, deserializeScene, descendantsOf, parentOf,
  activeVertexObjectIds, elementCentroidWorld, moveElementWorld,
  nodeVertexTargets, targetsCentroidWorld, scaleTargetsWorld, elementVertexIndices,
} from '../model/scene-model.js';
import {
  fitReference, normalizeReference, referenceRotationForView,
} from '../model/reference.js';
import { splitFace, extrudeFace } from '../model/operations.js';

export const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
export const MODES = ['object', 'vertex', 'edge', 'face'];

const emptySelection = () => ({ nodes: [], vertex: null, edge: null, face: null });

export class Store extends EventTarget {
  constructor() {
    super();
    this.scene = createStarterScene();
    this.view = 'perspective'; // active pane's view; app syncs on startup
    this.mode = 'object';
    this.selection = emptySelection();
    this.grid = { cell: 1, snap: true };
    this.showNormals = false; // face-normal arrows (toolbar checkbox)
    this.extrudeDistance = 1;
    // Set by modeler-app: () => ({ view, viewHeight, center }) for
    // the active pane, so a new reference plane can face that view,
    // fitted to 90% of its visible height and centered on its view
    // center. Null in standalone/test use (front, 9m, origin).
    this.activePaneInfo = null;
    this.status = '';
    this.undoStack = [];
    this.redoStack = [];
  }

  emit(kind) {
    this.dispatchEvent(new CustomEvent('change', { detail: { kind } }));
  }

  setStatus(text) {
    this.status = text;
    this.emit('status');
  }

  // --- view / mode / grid ---------------------------------------------------
  setView(view) {
    if (!VIEWS.includes(view) || view === this.view) return;
    this.view = view;
    this.emit('view');
  }

  setMode(mode) {
    if (!MODES.includes(mode) || mode === this.mode) return;
    this.mode = mode;
    this.selection = { ...this.selection, vertex: null, edge: null, face: null };
    this.emit('mode');
    this.emit('selection');
  }

  setGrid(patch) {
    this.grid = { ...this.grid, ...patch };
    this.emit('grid');
  }

  setShowNormals(show) {
    const value = Boolean(show);
    if (value === this.showNormals) return;
    this.showNormals = value;
    this.emit('normals');
  }

  setExtrudeDistance(distance) {
    this.extrudeDistance = distance;
    this.emit('grid'); // tool panel re-renders its inputs on grid changes
  }

  // --- selection --------------------------------------------------------------
  selectNodes(ids, { additive = false } = {}) {
    const nodes = additive
      ? [...new Set([...this.selection.nodes, ...ids])]
      : [...ids];
    this.selection = { nodes, vertex: null, edge: null, face: null };
    this.emit('selection');
  }

  // Add a node to the selection without dropping what's already
  // selected (Shift+drag in the viewport). Keeps the selection free
  // of ancestor/descendant duplicates: adding a group drops its
  // already-selected children (the group covers them), and adding a
  // node whose ancestor is already selected is a no-op for the node
  // list. `element` ({kind:'face'|'vertex'|'edge', ...}) optionally
  // sets the element selection at the same time.
  addNodeToSelection(id, element = null) {
    const covered = this.selection.nodes.some(
      (selected) => selected !== id
        && descendantsOf(this.scene, selected).includes(id),
    );
    const nodes = covered || this.selection.nodes.includes(id)
      ? [...this.selection.nodes]
      : [...this.selection.nodes.filter(
        (selected) => !descendantsOf(this.scene, id).includes(selected),
      ), id];
    const { kind, ...rest } = element ?? {};
    this.selection = {
      nodes,
      vertex: kind === 'vertex' ? rest : null,
      edge: kind === 'edge' ? rest : null,
      face: kind === 'face' ? rest : null,
    };
    this.emit('selection');
  }

  toggleNode(id) {
    const nodes = this.selection.nodes.includes(id)
      ? this.selection.nodes.filter((n) => n !== id)
      : [...this.selection.nodes, id];
    this.selection = { nodes, vertex: null, edge: null, face: null };
    this.emit('selection');
  }

  clearSelection() {
    this.selection = emptySelection();
    this.emit('selection');
  }

  // Element selection (vertex/edge/face) also selects the owning object.
  selectElement(kind, element) {
    this.selection = {
      nodes: element ? [element.nodeId] : this.selection.nodes,
      vertex: kind === 'vertex' ? element : null,
      edge: kind === 'edge' ? element : null,
      face: kind === 'face' ? element : null,
    };
    this.emit('selection');
  }

  pruneSelection() {
    const exists = (id) => Boolean(this.scene.nodes[id]);
    const sel = this.selection;
    sel.nodes = sel.nodes.filter(exists);
    for (const kind of ['vertex', 'edge', 'face']) {
      const el = sel[kind];
      if (!el) continue;
      const node = this.scene.nodes[el.nodeId];
      const valid = node?.kind === 'object' && (
        // A selected vertex must belong to an active object (Vertex
        // mode only edits the selection); anything else is stale.
        kind === 'vertex' ? el.index < node.mesh.vertices.length
          && activeVertexObjectIds(this.scene, sel).includes(el.nodeId)
          : kind === 'face' ? el.index < node.mesh.faces.length
            : el.a < node.mesh.vertices.length && el.b < node.mesh.vertices.length
      );
      if (!valid) sel[kind] = null;
    }
  }

  // --- history ------------------------------------------------------------------
  // Call before a mutation (once per drag / action) to make it undoable.
  beginHistory() {
    this.undoStack.push(serializeScene(this.scene));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.emit('history');
  }

  undo() {
    if (!this.undoStack.length) return;
    this.redoStack.push(serializeScene(this.scene));
    this.scene = deserializeScene(this.undoStack.pop());
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
  }

  redo() {
    if (!this.redoStack.length) return;
    this.undoStack.push(serializeScene(this.scene));
    this.scene = deserializeScene(this.redoStack.pop());
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
  }

  // Run a scene mutation as one undoable step.
  mutate(fn) {
    this.beginHistory();
    const result = fn(this.scene);
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    return result;
  }

  // Mutation during a drag: history was already begun at drag start.
  mutateTransient(fn) {
    fn(this.scene);
    this.emit('scene');
  }

  // --- scene actions --------------------------------------------------------------
  addBox() { return this.addPrimitive(addBox); }

  addSphere() { return this.addPrimitive(addSphere); }

  addCylinder() { return this.addPrimitive(addCylinder); }

  addPrimitive(factory) {
    const offset = (Object.keys(this.scene.nodes).length % 5) * 0.5;
    const id = this.mutate((scene) => factory(scene, { position: [offset, 1, offset] }));
    this.selectNodes([id]);
    this.setStatus(`Added ${this.scene.nodes[id].name}`);
    return id;
  }

  // Make an object a mask for a target object/group (or clear with
  // null). Rendered panes then draw target-minus-mask and hide the
  // mask; Solids/Wireframe keep showing both for positioning.
  setMaskFor(maskId, targetId) {
    const mask = this.scene.nodes[maskId];
    if (mask?.kind !== 'object') return;
    // Reference planes can be neither masks nor mask targets.
    if (targetId && (targetId === maskId || !this.scene.nodes[targetId]
      || this.scene.nodes[targetId].kind === 'reference')) return;
    if ((mask.maskFor ?? null) === (targetId ?? null)) return;
    this.mutate((scene) => { scene.nodes[maskId].maskFor = targetId ?? null; });
    this.setStatus(targetId
      ? `${mask.name} is now a mask for ${this.scene.nodes[targetId].name} `
        + '(cut shown in Rendered panes)'
      : `${mask.name} is no longer a mask`);
  }

  duplicateSelected() {
    const [first] = this.selection.nodes;
    if (!first) return;
    const id = this.mutate((scene) => duplicateNode(scene, first));
    this.selectNodes([id]);
    this.setStatus(`Duplicated to ${this.scene.nodes[id].name}`);
  }

  deleteSelected() {
    if (!this.selection.nodes.length) return;
    const ids = [...this.selection.nodes];
    this.mutate((scene) => ids.forEach((id) => {
      if (scene.nodes[id]) deleteNode(scene, id);
    }));
    this.clearSelection();
    this.setStatus(`Deleted ${ids.length} item${ids.length > 1 ? 's' : ''}`);
  }

  groupSelected() {
    try {
      const id = this.mutate((scene) => groupNodes(scene, this.selection.nodes));
      this.selectNodes([id]);
      this.setStatus(`Grouped into ${this.scene.nodes[id].name}`);
    } catch (error) {
      this.setStatus(error.message);
    }
  }

  ungroupSelected() {
    const [first] = this.selection.nodes;
    if (!first || this.scene.nodes[first]?.kind !== 'group') {
      this.setStatus('Select a group to ungroup');
      return;
    }
    const children = this.mutate((scene) => ungroupNode(scene, first));
    this.selectNodes(children);
    this.setStatus('Ungrouped');
  }

  splitSelectedFace() {
    const face = this.selection.face;
    if (!face) {
      this.setStatus('Select a face first (Face mode), then Split');
      return;
    }
    const node = this.scene.nodes[face.nodeId];
    try {
      const { newFaceIndices } = this.mutate((scene) => {
        const result = splitFace(scene.nodes[face.nodeId].mesh, face.index);
        scene.nodes[face.nodeId].mesh = result.mesh;
        return result;
      });
      this.selectElement('face', { nodeId: face.nodeId, index: newFaceIndices[0] });
      this.setStatus(`Split a face of ${node.name} — new vertices/edges are pullable`);
    } catch (error) {
      this.setStatus(error.message);
    }
  }

  extrudeSelectedFace() {
    const face = this.selection.face;
    if (!face) {
      this.setStatus('Select a face first (Face mode), then Extrude');
      return;
    }
    try {
      const { capFaceIndex } = this.mutate((scene) => {
        const result = extrudeFace(
          scene.nodes[face.nodeId].mesh, face.index, this.extrudeDistance,
        );
        scene.nodes[face.nodeId].mesh = result.mesh;
        return result;
      });
      this.selectElement('face', { nodeId: face.nodeId, index: capFaceIndex });
      this.setStatus(`Extruded ${this.extrudeDistance}m along the face normal`);
    } catch (error) {
      this.setStatus(error.message);
    }
  }

  // Numeric transform edit from the inspector (local position / rotation).
  setNodeTransform(id, { position, rotationDeg }) {
    this.mutate((scene) => {
      if (position) scene.nodes[id].position = [...position];
      if (rotationDeg) scene.nodes[id].rotationDeg = [...rotationDeg];
    });
  }

  // The selected vertex/edge/face element, or null. Inspector
  // position/scale and Move Up/Down target it when present.
  selectedElement() {
    const { vertex, edge, face } = this.selection;
    if (vertex) return { kind: 'vertex', ...vertex };
    if (edge) return { kind: 'edge', ...edge };
    if (face) return { kind: 'face', ...face };
    return null;
  }

  // Inspector position edit for an element: fields show the world
  // centroid, so setting one axis moves the element's vertices by
  // the difference along that axis. One undo step.
  setElementPositionAxis(axis, value) {
    const element = this.selectedElement();
    if (!element || !Number.isFinite(value)) return false;
    const centroid = elementCentroidWorld(this.scene, element);
    if (!centroid) return false;
    const delta = [0, 0, 0];
    delta[axis] = value - centroid[axis];
    if (!delta[axis]) return false;
    this.mutate((scene) => moveElementWorld(scene, element, delta));
    return true;
  }

  // Inspector scale edit: relative factor about the centroid along
  // one world axis, applied to the selected element, or to the
  // selected object/group meshes when no element is selected
  // (reference planes have no scale fields). Baked into vertices.
  scaleSelectedAxis(axis, factor) {
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return false;
    const element = this.selectedElement();
    if (element) {
      const centroid = elementCentroidWorld(this.scene, element);
      const targets = [{
        nodeId: element.nodeId,
        indices: elementVertexIndices(this.scene, element),
      }];
      if (!centroid || !targets[0].indices.length) return false;
      this.mutate((scene) => scaleTargetsWorld(scene, targets, centroid, axis, factor));
      return true;
    }
    const targets = this.selection.nodes
      .flatMap((id) => nodeVertexTargets(this.scene, id));
    if (!targets.length) return false;
    const centroid = targetsCentroidWorld(this.scene, targets);
    if (!centroid) return false;
    this.mutate((scene) => scaleTargetsWorld(scene, targets, centroid, axis, factor));
    return true;
  }

  moveSelectedWorld(delta) {
    // A selected element moves alone (its shared vertices pull the
    // adjacent faces with it); otherwise whole nodes move.
    const element = this.selectedElement();
    if (element) {
      this.mutate((scene) => moveElementWorld(scene, element, delta));
      return;
    }
    // Locked reference planes don't move, even when selected via the
    // outliner (a group containing one still moves as a unit).
    const ids = this.selection.nodes.filter((id) => {
      const node = this.scene.nodes[id];
      return node && !(node.kind === 'reference' && node.locked);
    });
    if (!ids.length) return;
    this.mutate((scene) => {
      for (const id of ids) translateNodeWorld(scene, id, delta);
    });
  }

  // Root ancestor of a node (itself when already at the root).
  rootAncestorOf(id) {
    let current = id;
    let parent = parentOf(this.scene, current);
    while (parent) {
      current = parent;
      parent = parentOf(this.scene, current);
    }
    return current;
  }

  isInSelection(id) {
    return this.selection.nodes.some(
      (selected) => selected === id || descendantsOf(this.scene, selected).includes(id),
    );
  }

  // --- reference image planes ---------------------------------------------------
  // Add a plane from a loaded image ({ image: dataUrl, aspect }),
  // facing the active pane's view (front when that pane is the
  // perspective view), height fitted to 90% of the pane's visible
  // height and centered on the pane's view center (projected onto
  // the facing plane through the origin), so the whole image is in
  // frame even when the camera center is offset from the origin.
  addReferencePlane({ image, aspect }) {
    const info = this.activePaneInfo?.()
      ?? { view: this.view, viewHeight: 9, center: [0, 0, 0] };
    const view = info.view === 'perspective' ? 'front' : info.view;
    const { width, position } = fitReference({
      view, viewHeight: info.viewHeight, center: info.center, aspect,
    });
    const id = this.mutate((scene) => addReference(scene, {
      image, aspect, width, view, position,
    }));
    this.selectNodes([id]);
    this.setStatus(
      `Added ${this.scene.nodes[id].name} facing the ${view} view — `
      + 'drag to position, lock it in the outliner when placed',
    );
    return id;
  }

  // Settings edit (width/opacity/depth/side/flags/image). One undo
  // step, unless `transient` — the opacity slider begins history once
  // at drag start and streams transient updates.
  updateReference(id, patch, { transient = false } = {}) {
    if (this.scene.nodes[id]?.kind !== 'reference') return;
    const apply = (scene) => normalizeReference(
      Object.assign(scene.nodes[id], patch),
    );
    if (transient) {
      this.mutateTransient(apply);
      this.emit('selection'); // inspector readouts follow the slider
    } else {
      this.mutate(apply);
    }
  }

  // Re-orient a plane to face a view, keeping its position.
  alignReference(id, view) {
    const node = this.scene.nodes[id];
    if (node?.kind !== 'reference') return;
    this.mutate((scene) => {
      scene.nodes[id].rotationDeg = referenceRotationForView(view);
    });
    this.setStatus(`${node.name} aligned to the ${view} view`);
  }

  // --- import / export ------------------------------------------------------------
  exportScene() {
    return serializeScene(this.scene);
  }

  importScene(json) {
    const scene = deserializeScene(json); // throws on bad input, scene untouched
    this.beginHistory();
    this.scene = scene;
    this.clearSelection();
    this.emit('scene');
    this.setStatus('Scene imported');
  }
}
