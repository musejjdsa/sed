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
  createStarterScene, addBox, addSphere, addCylinder, addPlane,
  addCircle, addReference, addFigure,
  groupNodes, ungroupNode, planReparent, reparentNodes,
  duplicateNode, duplicateLinkedNode,
  makeSingleUser, instanceCount, isInstance, syncSharedMeshes,
  captureSharedMeshState, deleteNode,
  captureLinkedGroupState, syncLinkedGroups, linkedRootOf,
  translateNodeWorld, serializeScene, deserializeScene,
  deserializeSceneWithReport, hierarchyRepairSummary,
  repairSceneHierarchy, descendantsOf, parentOf,
  elementsCentroidWorld, moveElementsWorld, moveTargetsWorld,
  rotateTargetsWorld, rotateNodeWorldAbout,
  elementTargets,
  nodeVertexTargets, targetsCentroidWorld, scaleTargetsWorld, worldPosition,
  targetsBoundsWorld,
  bakeMask, bakeAllMasks, bakeIntersection, bakeAllIntersections,
  isMask, isIntersection, booleanAssignmentFor,
  mergeAndWeld, activeVertexObjectIds,
  unionObjects, unionObjectIds, cleanupObjects, cleanupObjectIds,
  cleaveFaceBetweenPoints, cleaveObjects, cleavableObjectIds,
  planeCrossesObjects, worldMatrix, normalizeNodeSelection,
  applyTransforms, applyTransformsWouldChange, flipSceneFaces,
  setOriginToPivot, setOriginToPivotWouldChange,
  recalculateSceneOutside, clearStalePrimitiveParams,
  normalizePrimitiveParams, regeneratePrimitive,
  isParametricPrimitiveIntact, generateWallIn, nodeBoundsWorld,
} from '../model/scene-model.js';
import { planWallIn } from '../model/wall-in.js';
import {
  FIGURE_DEFAULT_HEIGHTS, figureVariant, normalizeFigure,
} from '../model/figure.js';
import {
  duplicatePlacement, unionBounds,
} from '../model/duplicate-placement.js';
import { primitivePlacement } from '../model/add-placement.js';
import {
  appliedCropFields, fitReference, normalizeCrop, normalizeReference,
  referenceRotationForView,
} from '../model/reference.js';
import {
  VISIBILITY_LABELS, effectiveVisibility, nextVisibility,
  nodeVisibility, setNodeVisibility,
} from '../model/visibility.js';
import {
  anyNodeLocked, effectiveLocked, isLibraryInternal, lockChainOf,
  lockingNodeId, nodeLocked, setNodeLocked,
} from '../model/locking.js';
import {
  createLibraryItem, isLibraryFileData, isLibraryInstance,
  itemFromInstanceStamp, parseLibraryFile, placeLibraryItem,
  sceneFromLibraryItem, switchLibraryVariant,
} from '../model/library-item.js';
import {
  splitFace, extrudeFace, dissolveEdges, deleteFaces, dissolveVertices,
  insetFaces, maxInsetAmount, extrudeFaces, createFace, joinFaces,
} from '../model/operations.js';
import {
  applyMaterialToSelection, captureTextureClipboard, createMaterial,
  deleteMaterial, duplicateMaterial, ensureSceneMaterials,
  pasteTextureClipboard, selectionFaceTextures,
  setSelectionFaceTexture, updateMaterial,
} from '../model/materials.js';
import { faceCenter, faceNormal } from '../model/mesh-data.js';
import {
  applyAlignInView, applyDistributeInView, planAlignInView,
  planDistributeInView,
} from '../model/align.js';
import { normalizePivot } from '../model/pivot.js';
import {
  DEFAULT_WALK_SCALE, normalizeWalkScale, walkScaleForHeight,
} from '../model/walkthrough.js';
import {
  addCreatedToIsolation, createIsolation, isolatedNodeIds,
} from '../model/isolation.js';
import {
  formatLength, formatLengthVector, formatVolume,
  normalizeUnitSystem, parseLengthToMetres, unitSystemLabel,
} from '../model/units.js';
import {
  invert, transformDirection, transformPoint,
} from '../model/mat4.js';
import {
  DEFAULT_GRID_SETTINGS, normalizeGridSettings,
} from '../view/grid-settings.js';
import {
  DEFAULT_GHOST_SETTINGS, normalizeGhostSettings,
} from '../view/ghost-settings.js';
import {
  appendDiagnostic, describeCleaveEndpoint, describeCleavePlane,
  formatDiagnosticsText, normalizeDiagnosticSettings, trimDiagnostics,
} from './diagnostics.js';

export const VIEWS = ['front', 'right', 'rear', 'left', 'top', 'perspective'];
export const MODES = ['object', 'vertex', 'edge', 'face'];

export const MODE_HINTS = {
  object: 'Object mode — C cleave',
  vertex: 'Vertex mode — Shift+F create face',
  edge: 'Edge mode — Shift+F create face',
  face: 'Face mode — S split · X extrude · I inset · C cleave · J join',
};

// Selection: `nodes` (object/group/reference ids) plus `elements`,
// a set of { kind:'vertex'|'edge'|'face', nodeId, index|a,b } from
// marquee/shift-click. `vertex`/`edge`/`face` are derived singletons
// (set only when the set holds exactly one element of that kind) so
// split/extrude and older readers keep working unchanged.
// `activeNodeId` is the last node the user selected/touched — the
// one Align moves while the rest of the selection stays put as the
// reference. It defaults to the last node in the list and is
// always a member of `nodes` (or null when empty).
export const elementKey = (element) => (element.kind === 'edge'
  ? `edge:${element.nodeId}:${Math.min(element.a, element.b)}:${Math.max(element.a, element.b)}`
  : `${element.kind}:${element.nodeId}:${element.index}`);

const makeSelection = (nodes, elements = [], activeNodeId = undefined) => {
  const unique = [...new Map(elements.map((el) => [elementKey(el), el])).values()];
  const sole = unique.length === 1 ? unique[0] : null;
  const { kind, ...rest } = sole ?? {};
  const nodeIds = [...new Set(nodes)];
  return {
    nodes: nodeIds,
    activeNodeId: nodeIds.includes(activeNodeId)
      ? activeNodeId
      : nodeIds[nodeIds.length - 1] ?? null,
    elements: unique,
    vertex: kind === 'vertex' ? rest : null,
    edge: kind === 'edge' ? rest : null,
    face: kind === 'face' ? rest : null,
  };
};

const emptySelection = () => makeSelection([]);

export class Store extends EventTarget {
  constructor() {
    super();
    this.scene = createStarterScene();
    this.view = 'perspective'; // active pane's view; app syncs on startup
    this.mode = 'object';
    this.selection = emptySelection();
    // `show` mirrors the ACTIVE pane's grid visibility (per-pane
    // state lives in the layout; modeler-app syncs this so the
    // options-bar/View-menu Grid toggle acts on the active pane).
    this.grid = { cell: 1, snap: true, show: true };
    this.showNormals = false; // face-normal arrows (View menu toggle)
    // Perspective pane camera(s) drawn in ortho panes (View menu
    // / All Preferences > General; persisted with the layout).
    this.showPerspectiveCamera = false;
    // Nest instances under their display parent in the outliner
    // (View menu / All Preferences > General; persisted with the
    // layout). Display only — scene hierarchy is untouched.
    // On by default.
    this.nestInstancesInOutliner = true;
    // Auto-expand library subtrees in the outliner (All
    // Preferences > General > Outliner; persisted with layout).
    // Off by default: a placed library item is one row until
    // right-click Show Subtree (per-instance explicit flag wins).
    this.autoExpandLibrarySubtrees = false;
    // Isolated view (View > Isolate Selection, Alt+I): null, or
    // { rootIds, label } from model/isolation.js. Editor state
    // only — never scene JSON/autosave/layout. modeler-app owns
    // the pre-isolation pane-camera/layout snapshot and restores
    // it when this returns to null.
    this.isolation = null;
    // Walkthrough mode (View > Walkthrough, Alt+W): true while
    // the player is inside the scene first-person. Editor state
    // only — modeler-app owns the player, pointer lock and the
    // pre-walk camera/layout snapshot; this flag exists so the
    // menu checkbox, toolbar Play button and status hint agree.
    this.walkthroughActive = false;
    // Walkthrough player scale (All Preferences > Walkthrough;
    // 0.1 = 1/10-scale player for 1/10-scale buildings).
    // Persisted with the layout by modeler-app.
    this.walkScale = normalizeWalkScale(null);
    // Length display/input system (All Preferences > General >
    // Units): 'metric' | 'imperial'. Facade only — scene values
    // stay metres; persisted with the layout by modeler-app.
    this.unitSystem = normalizeUnitSystem(null);
    // Set by modeler-app: () => [perspective-camera descriptors]
    // for every Perspective pane, so ortho panes can draw their
    // position/frustum. Null in standalone/test use.
    this.perspectiveCameras = null;
    // Preferences > Spotlight Grid: Perspective floor grid only
    // around the selection (persisted with the layout).
    this.spotlightGrid = false;
    // Grid presentation (colours/opacity/major-every/axes),
    // edited in the options-bar popover, persisted with the layout.
    this.gridSettings = normalizeGridSettings(null);
    // Ghost-visibility presentation (All Preferences >
    // Appearance), persisted with the layout.
    this.ghostSettings = normalizeGhostSettings(null);
    this.extrudeDistance = 1;
    this.insetDistance = 0.25; // last inset amount (m), exact field
    // Armed inset preview: { targets, amount, maxAmount, snapshot,
    // selection } — scene shows the preview transiently; click/
    // Enter commits as one undo step, Escape restores snapshot.
    this.insetArmed = null;
    // Face-arrow drag preview: { faces, vertexMoves, centroid,
    // normal, distance, snapshot, selection } or null. The arrow
    // itself shows whenever faces are selected in Face mode and
    // translates those faces along their normal(s); Extrude (X)
    // is the topology-creating operation.
    this.faceArrowDrag = null;
    this.cleaveArmed = false; // C / Cleave button arms the cleave tool
    this.cleaveFaceTarget = null; // {nodeId, index} captured at arm (Face mode)
    this.cleavePoint = null; // first placed edge point {a, b, t}, awaiting second
    // Current ghost edge point {a, b, t, snap}, shared so every
    // pane draws the ghost/placed/chord markers (ortho panes
    // included), not just the hovered one. snap is the Shift
    // alignment {axis, value, vertexIndex} or null.
    this.cleaveGhost = null;
    // Object-cleave drag line { start, end } and hover preview
    // endpoint, each { world, snap } with the endpoint snap kind
    // (vertex/midpoint/alignment/grid/free). Shared like the face
    // ghost so every pane draws the start/end dots and the line
    // between them, not just the pane being dragged in.
    this.cleaveObjectDrag = null;
    this.cleaveObjectPreview = null;
    // Transform gizmo: null (normal select/drag) | 'move' |
    // 'rotate' | 'scale'. Handles draw at the selection centroid
    // in every pane and take picking precedence (controller).
    this.gizmoMode = null;
    // Active Shift alignment snap during a Move-gizmo drag:
    // [{ axis, value, dragged:{point,label}, source:{point,
    // label,nodeId,index} }] or null. Shared so every pane draws
    // the guide + source ring, not just the dragged pane.
    this.gizmoAlignmentSnap = null;
    // Custom transform pivot { enabled, point:[x,y,z] world }:
    // when enabled, the Rotate/Scale gizmo and the inspector
    // Rotation delta / Scale factor act about this point instead
    // of the selection centroid (Move is unchanged — translation
    // has no centre). Editor state, persisted with the layout by
    // modeler-app; never in scene JSON/autosave (pivot.js).
    this.pivot = normalizePivot(null);
    // Pivot marker hover/drag highlight (shared so every pane
    // draws the marker hot, not just the hovered one).
    this.pivotHot = false;
    // Material library selection (UI state, not serialized): the
    // material the Materials panel edits / Apply assigns.
    ensureSceneMaterials(this.scene);
    this.selectedMaterialId = Object.keys(this.scene.materials)[0] ?? null;
    // Texture copy/paste clipboard (materials.js): material +
    // per-face transform, mode-aware. Editor state, not serialized.
    this.textureClipboard = null;
    // Copy/Paste Transforms clipboard (outliner context menu):
    // { sourceName, position, rotationDeg, scale|null } copied
    // from one node, pasted onto one or more. Editor state,
    // not serialized; survives scene switches.
    this.transformClipboard = null;
    // Set by modeler-app: () => ({ view, viewHeight, viewWidth,
    // aspect, center, u/v or camera basis }) for the active pane,
    // so a new reference plane can face that view, fitted to 90% of
    // its visible height and centered on its view center, a
    // duplicate can be kept inside the current view, and a new
    // primitive/figure lands in the current view. Null in
    // standalone/test use (front, 9m, origin).
    this.activePaneInfo = null;
    // Successive Add Box/Sphere/… count, so consecutive adds step
    // sideways from the view centre instead of stacking exactly
    // (add-placement.js). Editor state, not serialized.
    this.primitiveAddSequence = 0;
    // Set by modeler-app: () => world direction from the scene
    // toward the active pane's camera, so a free-standing created
    // face can face the viewer. Null in standalone/test use.
    this.activeCameraDirection = null;
    this.status = '';
    // Diagnostics log (app/diagnostics.js): session-only entries,
    // settings persisted with the layout by modeler-app.
    this.diagnosticSettings = normalizeDiagnosticSettings(null);
    this.diagnostics = [];
    this.diagnosticsOpen = false; // View > Diagnostics panel
    this.undoStack = [];
    this.redoStack = [];
  }

  emit(kind) {
    // An armed cleave names a specific face/object set; any scene
    // or selection change underneath it (undo, inspector edit,
    // outliner click…) cancels it rather than cutting stale
    // indices. The cleave actions themselves disarm before they
    // commit/select, so they don't trip this.
    if (this.cleaveArmed && (kind === 'scene' || kind === 'selection')) {
      this.disarmCleave();
    }
    // Same for an armed inset preview, except its own preview
    // emits (flagged) — an outside scene/selection change cancels
    // the preview instead of committing stale face indices.
    if (this.insetArmed && !this.applyingInsetPreview
      && (kind === 'scene' || kind === 'selection')) {
      this.cancelInset();
    }
    if (this.faceArrowDrag && !this.applyingFaceArrowPreview
      && (kind === 'scene' || kind === 'selection')) {
      this.cancelFaceArrowDrag();
    }
    this.dispatchEvent(new CustomEvent('change', { detail: { kind } }));
  }

  setStatus(text) {
    this.status = text;
    this.emit('status');
  }

  // --- diagnostics --------------------------------------------------------------
  // Record one major action + outcome (no-op when disabled).
  // Details are formatted at the call site, where the snap/plane/
  // counts are known. Emits 'diagnostics' for the panel/menu.
  recordDiagnostic(action, outcome, details = '') {
    const before = this.diagnostics.length;
    appendDiagnostic(this.diagnostics, this.diagnosticSettings, {
      action, outcome, details,
    });
    if (this.diagnostics.length !== before
      || this.diagnosticSettings.enabled) {
      this.emit('diagnostics');
    }
  }

  setDiagnosticSettings(patch) {
    const next = normalizeDiagnosticSettings({
      ...this.diagnosticSettings, ...patch,
    });
    if (JSON.stringify(next) === JSON.stringify(this.diagnosticSettings)) {
      return;
    }
    this.diagnosticSettings = next;
    trimDiagnostics(this.diagnostics, next);
    this.emit('diagnostics'); // panel + prefs sync; app persists
  }

  clearDiagnostics() {
    if (!this.diagnostics.length) return;
    this.diagnostics = [];
    this.emit('diagnostics');
  }

  setDiagnosticsOpen(open) {
    const value = Boolean(open);
    if (value === this.diagnosticsOpen) return;
    this.diagnosticsOpen = value;
    this.emit('diagnostics');
  }

  diagnosticsText() {
    return formatDiagnosticsText(this.diagnostics);
  }

  // --- view / mode / grid ---------------------------------------------------
  setView(view) {
    if (!VIEWS.includes(view) || view === this.view) return;
    this.view = view;
    this.emit('view');
  }

  setMode(mode) {
    if (!MODES.includes(mode) || mode === this.mode) return;
    this.cancelInset();
    this.cancelFaceArrowDrag();
    this.disarmCleave();
    this.mode = mode;
    this.selection = makeSelection(
      this.selection.nodes, [], this.selection.activeNodeId,
    );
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

  setShowPerspectiveCamera(show) {
    const value = Boolean(show);
    if (value === this.showPerspectiveCamera) return;
    this.showPerspectiveCamera = value;
    this.emit('perspective-camera');
  }

  setWalkScale(scale) {
    const value = normalizeWalkScale(scale);
    if (value === this.walkScale) return;
    this.walkScale = value;
    this.emit('walkthrough');
  }

  // Custom player height (metres, already unit-converted by the
  // caller): sets the effective scale, so presets, the numeric
  // scale, the HUD and layout persistence all follow. Invalid
  // heights are ignored rather than resetting the player.
  setWalkHeight(height) {
    if (typeof height !== 'number'
      || !Number.isFinite(height) || height <= 0) return;
    this.setWalkScale(walkScaleForHeight(height));
  }

  // Back to the standard player: scale 1, 1.8m tall, eye 1.7m.
  resetWalkHeight() {
    this.setWalkScale(DEFAULT_WALK_SCALE);
  }

  setUnitSystem(system) {
    const value = normalizeUnitSystem(system);
    if (value === this.unitSystem) return;
    this.unitSystem = value;
    this.emit('units');
    this.setStatus(value === 'imperial'
      ? `Units: ${unitSystemLabel(value)} — lengths in ft/in, plain numbers are feet`
      : `Units: ${unitSystemLabel(value)} — lengths in metres`);
  }

  // Length readout in the current system, for status sentences.
  lengthText(metres, options = {}) {
    return formatLength(metres, this.unitSystem,
      { withUnit: true, ...options });
  }

  setWalkthroughActive(active) {
    const value = Boolean(active);
    if (value === this.walkthroughActive) return;
    this.walkthroughActive = value;
    this.emit('walkthrough');
  }

  setNestInstancesInOutliner(nest) {
    const value = Boolean(nest);
    if (value === this.nestInstancesInOutliner) return;
    this.nestInstancesInOutliner = value;
    this.emit('outliner');
  }

  setAutoExpandLibrarySubtrees(auto) {
    const value = Boolean(auto);
    if (value === this.autoExpandLibrarySubtrees) return;
    this.autoExpandLibrarySubtrees = value;
    this.emit('outliner');
  }

  // Right-click Show/Hide Subtree on a library instance: sets
  // the explicit per-instance flag (scene JSON, one undo), so
  // the preference no longer decides for this instance.
  setShowLibrarySubtree(id, shown) {
    const node = this.scene.nodes[id];
    if (!node?.library?.variants?.length) return null;
    const value = Boolean(shown);
    if (node.showLibrarySubtree === value) return value;
    this.mutate((scene) => {
      scene.nodes[id].showLibrarySubtree = value;
    });
    this.setStatus(value
      ? `${node.name}: subtree shown in Scene list`
      : `${node.name}: subtree hidden in Scene list`);
    this.recordDiagnostic('Library subtree', 'success',
      `${node.name} subtree ${value ? 'shown' : 'hidden'}`);
    return value;
  }

  // --- copy / paste transforms (outliner context menu) ----------------------
  // Copy one node's local transform (position / rotationDeg /
  // scale). Scale exists only on library instances (ordinary
  // nodes bake scale into geometry), so it is null for them.
  // The custom pivot is global editor state, not per-node, so
  // it is not part of a copied transform.
  copyTransforms(id) {
    const node = this.scene.nodes[id];
    if (!node) return null;
    this.transformClipboard = {
      sourceName: node.name,
      position: [...(node.position ?? [0, 0, 0])],
      rotationDeg: [...(node.rotationDeg ?? [0, 0, 0])],
      scale: node.scale ? [...node.scale] : null,
    };
    const { position, rotationDeg, scale } = this.transformClipboard;
    this.setStatus(`Copied transforms from ${node.name}`);
    this.recordDiagnostic('Copy transforms', 'success',
      `${node.name}: position [${position.join(', ')}], `
      + `rotation [${rotationDeg.join(', ')}]deg`
      + (scale ? `, scale [${scale.join(', ')}]` : ''));
    return this.transformClipboard;
  }

  canPasteTransforms() {
    return Boolean(this.transformClipboard);
  }

  // Paste the copied transform onto each target (object /
  // group / reference / figure / library instance) as one
  // undo step. Locked and library-internal targets are
  // refused. Scale pastes onto library instances (a null
  // copied scale resets them to 1); ordinary targets keep
  // their baked geometry, so a non-identity copied scale is
  // skipped for them and reported.
  pasteTransforms(ids) {
    const clip = this.transformClipboard;
    if (!clip) {
      this.setStatus('Paste Transforms refused — copy transforms first');
      this.recordDiagnostic('Paste transforms', 'refused',
        'transform clipboard is empty');
      return 0;
    }
    const targets = [...new Set(ids ?? [])].filter((id) => (
      this.scene.nodes[id]
      && !effectiveLocked(this.scene, id)
      && !isLibraryInternal(this.scene, id)
    ));
    if (!targets.length) {
      this.setStatus('Paste Transforms refused — no unlocked target');
      this.recordDiagnostic('Paste transforms', 'refused',
        'no unlocked, non-library-internal target');
      return 0;
    }
    const same = (a, b) => a?.length === b?.length
      && a.every((value, axis) => value === b[axis]);
    const scaleFor = (id) => (isLibraryInstance(this.scene, id)
      ? [...(clip.scale ?? [1, 1, 1])] : null);
    const changed = targets.filter((id) => {
      const node = this.scene.nodes[id];
      const scale = scaleFor(id);
      return !same(node.position, clip.position)
        || !same(node.rotationDeg, clip.rotationDeg)
        || (scale !== null && !same(node.scale ?? [1, 1, 1], scale));
    });
    if (!changed.length) {
      this.setStatus(targets.length === 1
        ? `${this.scene.nodes[targets[0]].name} already has `
          + `the transforms copied from ${clip.sourceName}`
        : `All ${targets.length} targets already have the `
          + `transforms copied from ${clip.sourceName}`);
      this.recordDiagnostic('Paste transforms', 'refused',
        'targets already match the copied transform');
      return 0;
    }
    const skippedScale = clip.scale
      && clip.scale.some((value) => value !== 1)
      ? changed.filter((id) => !isLibraryInstance(this.scene, id)).length
      : 0;
    this.mutate((scene) => {
      for (const id of changed) {
        const node = scene.nodes[id];
        node.position = [...clip.position];
        node.rotationDeg = [...clip.rotationDeg];
        const scale = scaleFor(id);
        if (scale !== null) node.scale = scale;
      }
    });
    const names = changed.map((id) => this.scene.nodes[id].name);
    this.setStatus(
      `Pasted transforms from ${clip.sourceName} onto `
      + (names.length === 1 ? names[0] : `${names.length} items`)
      + (skippedScale
        ? ` (scale skipped for ${skippedScale} non-library `
          + `${skippedScale === 1 ? 'item' : 'items'} — scale is baked)`
        : ''),
    );
    this.recordDiagnostic('Paste transforms', 'success',
      `${clip.sourceName} -> ${names.join(', ')}`
      + (skippedScale ? `; scale skipped x${skippedScale}` : ''));
    return changed.length;
  }

  // --- isolated view ----------------------------------------------------------
  // Everything except the isolated roots' subtrees vanishes from
  // render + viewport picking in every pane (outliner/inspector
  // still reach the whole scene). The set is fixed at entry:
  // selection changes do not widen it — Re-isolate Selection
  // replaces it, Exit Isolation (Alt+I / banner / Escape) ends
  // it. Nodes created while isolated join the set (mutate diff).
  canIsolateSelection() {
    return Boolean(createIsolation(this.scene, this.selection));
  }

  isolatedNodeIdSet() {
    return isolatedNodeIds(this.scene, this.isolation);
  }

  isNodeIsolatedVisible(id) {
    return !this.isolation || this.isolatedNodeIdSet().has(id);
  }

  // Enter, or re-isolate the current selection when already
  // isolated (the app keeps the original camera snapshot then,
  // so exit still returns to the pre-isolation view).
  enterIsolation() {
    const next = createIsolation(this.scene, this.selection);
    if (!next) {
      this.setStatus('Isolate refused — select an object, group or face first');
      this.recordDiagnostic('Isolate selection', 'refused',
        'nothing selected');
      return false;
    }
    const reisolating = Boolean(this.isolation);
    this.isolation = next;
    this.emit('isolation');
    this.setStatus(
      `${reisolating ? 'Re-isolated' : 'Isolated'} ${next.label}`
      + ' — Alt+I or Exit Isolation to return',
    );
    this.recordDiagnostic('Isolate selection', 'success',
      `${reisolating ? 're-isolated' : 'isolated'} ${next.label}`);
    return true;
  }

  exitIsolation() {
    if (!this.isolation) return false;
    const { label } = this.isolation;
    this.isolation = null;
    // modeler-app restores the snapshot on this emit.
    this.emit('isolation');
    this.setStatus(`Exited isolation (${label}) — previous view restored`);
    this.recordDiagnostic('Isolate selection', 'success',
      `exited isolation (${label})`);
    return true;
  }

  toggleIsolation() {
    return this.isolation ? this.exitIsolation() : this.enterIsolation();
  }

  // New/Import replace the scene wholesale: isolation ends (the
  // app restores the pre-isolation cameras on the emit, then the
  // new/import framing runs). Silent — those actions set status.
  clearIsolationForSceneReplace() {
    if (!this.isolation) return;
    this.isolation = null;
    this.emit('isolation');
  }

  setGridSettings(patch) {
    const next = normalizeGridSettings({ ...this.gridSettings, ...patch });
    if (JSON.stringify(next) === JSON.stringify(this.gridSettings)) return;
    this.gridSettings = next;
    this.emit('grid'); // panes rebuild; app persists; popover syncs
  }

  resetGridSettings() {
    this.setGridSettings({ ...DEFAULT_GRID_SETTINGS });
  }

  setGhostSettings(patch) {
    const next = normalizeGhostSettings({ ...this.ghostSettings, ...patch });
    if (JSON.stringify(next) === JSON.stringify(this.ghostSettings)) return;
    this.ghostSettings = next;
    this.emit('appearance'); // panes rebuild; app persists; prefs sync
  }

  resetGhostSettings() {
    this.setGhostSettings({ ...DEFAULT_GHOST_SETTINGS });
  }

  // --- tri-state visibility (outliner eye) ----------------------------------
  // Own state cycles on -> ghost -> off -> on. Effective state
  // (ancestor groups combined, most restrictive wins) drives
  // rendering/picking; see model/visibility.js. One undo step,
  // selection untouched — a Ghost/Off node stays selected and
  // editable via outliner/inspector, viewport clicks pass through.
  cycleVisibility(id) {
    const node = this.scene.nodes[id];
    if (!node) return null;
    return this.setVisibility(id, nextVisibility(nodeVisibility(node)));
  }

  setVisibility(id, state) {
    const node = this.scene.nodes[id];
    if (!node) return null;
    if (isLibraryInternal(this.scene, id)) {
      this.setStatus(`${node.name} is inside a library item — `
        + 'set visibility on the item itself');
      return null;
    }
    const before = nodeVisibility(node);
    const after = this.mutate((scene) => (
      setNodeVisibility(scene.nodes[id], state)
    ));
    if (after === before) return after;
    const effective = effectiveVisibility(this.scene, id);
    this.setStatus(`${node.name}: visibility ${VISIBILITY_LABELS[after]}`
      + (effective !== after
        ? ` (effective ${VISIBILITY_LABELS[effective]} via group)`
        : ''));
    this.recordDiagnostic('Visibility', 'success',
      `${node.name} (${node.kind}) ${before} -> ${after}`
      + (effective !== after ? `, effective ${effective}` : ''));
    return after;
  }

  // Context-menu Visibility submenu: set every selected node to
  // one state as a single undo step (own states; group-effective
  // combination still applies on top).
  setVisibilityMany(ids, state) {
    const targets = [...new Set(ids)].filter((id) => this.scene.nodes[id]);
    if (!targets.length) return null;
    const changed = targets.filter(
      (id) => nodeVisibility(this.scene.nodes[id]) !== state,
    );
    if (!changed.length) return state;
    const after = this.mutate((scene) => {
      let result = state;
      for (const id of targets) {
        result = setNodeVisibility(scene.nodes[id], state);
      }
      return result;
    });
    const names = changed.map((id) => this.scene.nodes[id].name);
    this.setStatus(names.length === 1
      ? `${names[0]}: visibility ${VISIBILITY_LABELS[after]}`
      : `${names.length} items: visibility ${VISIBILITY_LABELS[after]}`);
    this.recordDiagnostic('Visibility', 'success',
      `${names.join(', ')} -> ${after}`);
    return after;
  }

  // --- selection locks (outliner padlock) -----------------------------------
  // Own flag per node; a locked group locks its subtree
  // effectively (model/locking.js). Locked nodes leave the
  // selection (pruneSelection) and cannot re-enter it until
  // unlocked — viewport picking skips them entirely, so clicks
  // pass through to whatever is behind. One undo step per call.
  isLocked(id) {
    return effectiveLocked(this.scene, id);
  }

  hasLockedNodes() {
    return anyNodeLocked(this.scene);
  }

  // Set one node's own lock. Locking a selected node deselects
  // it (and anything under it); unlocking a node still under a
  // locked group leaves it effectively locked (status says so).
  setLocked(id, locked) {
    const node = this.scene.nodes[id];
    if (!node) return null;
    if (isLibraryInternal(this.scene, id)) {
      this.setStatus(`${node.name} is inside a library item — `
        + 'transform-only; open the item JSON to edit it');
      return null;
    }
    if (nodeLocked(node) === Boolean(locked)) return nodeLocked(node);
    const after = this.mutate((scene) => (
      setNodeLocked(scene.nodes[id], locked)
    ));
    const via = lockingNodeId(this.scene, id);
    const viaName = via && via !== id
      ? this.scene.nodes[via].name : null;
    this.setStatus(after
      ? `${node.name}: locked — clicks pass through, unlock in the Scene list`
      : `${node.name}: unlocked`
        + (viaName ? ` (still locked via ${viaName})` : ''));
    this.recordDiagnostic('Lock', 'success',
      `${node.name} (${node.kind}) locked ${after ? 'on' : 'off'}`
      + (viaName ? `, effective via ${viaName}` : ''));
    return after;
  }

  // Padlock / context-menu toggle: an effectively locked row
  // unlocks fully (own flag + every locked ancestor, so the row
  // is selectable again); an unlocked row locks its own flag.
  toggleLocked(id) {
    const node = this.scene.nodes[id];
    if (!node) return null;
    if (isLibraryInternal(this.scene, id)) {
      this.setStatus(`${node.name} is inside a library item — `
        + 'transform-only; open the item JSON to edit it');
      return null;
    }
    if (!effectiveLocked(this.scene, id)) return this.setLocked(id, true);
    const chain = lockChainOf(this.scene, id)
      .filter((chainId) => nodeLocked(this.scene.nodes[chainId]));
    this.mutate((scene) => {
      for (const chainId of chain) setNodeLocked(scene.nodes[chainId], false);
    });
    const names = chain.map((chainId) => this.scene.nodes[chainId].name);
    this.setStatus(names.length === 1
      ? `${names[0]}: unlocked`
      : `${node.name}: unlocked (${names.join(', ')})`);
    this.recordDiagnostic('Lock', 'success',
      `${node.name} (${node.kind}) unlocked; cleared ${names.join(', ')}`);
    return false;
  }

  // Edit > Lock Selection: lock every selected root (element
  // selections lock their owner objects). Selection clears.
  lockSelection() {
    const targets = this.selectedRootIds()
      .filter((id) => !nodeLocked(this.scene.nodes[id]));
    if (!targets.length) return false;
    this.mutate((scene) => {
      for (const id of targets) setNodeLocked(scene.nodes[id], true);
    });
    const names = targets.map((id) => this.scene.nodes[id].name);
    this.setStatus(names.length === 1
      ? `${names[0]}: locked — unlock in the Scene list`
      : `${names.length} items locked — unlock in the Scene list`);
    this.recordDiagnostic('Lock', 'success',
      `locked ${names.join(', ')}`);
    return true;
  }

  // Edit > Unlock All: clear every own lock in the scene.
  unlockAll() {
    const targets = Object.values(this.scene.nodes)
      .filter((node) => nodeLocked(node)).map((node) => node.id);
    if (!targets.length) return false;
    this.mutate((scene) => {
      for (const id of targets) setNodeLocked(scene.nodes[id], false);
    });
    this.setStatus(targets.length === 1
      ? 'Unlocked 1 item' : `Unlocked ${targets.length} items`);
    this.recordDiagnostic('Lock', 'success',
      `unlocked all (${targets.length})`);
    return true;
  }

  // --- rename (outliner double-click / F2, inspector Name) ------------------
  // Names are labels only: duplicates are allowed (ids are the
  // identity), surrounding whitespace is trimmed, and an empty
  // name is refused with the old name kept. One undo step;
  // autosave/export persist via the 'scene' emit.
  renameNode(id, rawName) {
    const node = this.scene.nodes[id];
    if (!node) return false;
    if (isLibraryInternal(this.scene, id)) {
      this.setStatus('Rename refused — inside a library item '
        + '(transform-only)');
      return false;
    }
    const name = String(rawName ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!name) {
      this.setStatus(`Rename refused — name can't be empty (${node.name} kept)`);
      this.recordDiagnostic('Rename', 'refused',
        `${node.name} (${node.kind}): empty name`);
      return false;
    }
    if (name === node.name) return true; // no-op: no undo step
    const before = node.name;
    this.mutate((scene) => { scene.nodes[id].name = name; });
    this.setStatus(`Renamed ${before} to ${name}`);
    this.recordDiagnostic('Rename', 'success',
      `${before} -> ${name} (${node.kind})`);
    return true;
  }

  // F2 in a pane: ask the outliner to open its inline editor for
  // the single selected node (the outliner owns the editor UI).
  requestRenameSelected() {
    if (this.selection.nodes.length !== 1
      || this.selection.elements.length) return false;
    this.emit('rename-request');
    return true;
  }

  // Sibling order (outliner context menu Move Up/Down, Bring to
  // Front/Send to Back): order within the parent group — or the
  // roots — only. No layers concept; geometry/rendering order of
  // the scene itself is untouched beyond list order. One undo.
  siblingOrder(id) {
    if (!this.scene.nodes[id]) return null;
    const parentId = parentOf(this.scene, id);
    const list = parentId
      ? this.scene.nodes[parentId].children
      : this.scene.roots;
    const index = list.indexOf(id);
    return index < 0 ? null : { parentId, index, count: list.length };
  }

  reorderNode(id, where) {
    const order = this.siblingOrder(id);
    if (!order) return false;
    const target = {
      up: order.index - 1,
      down: order.index + 1,
      front: 0,
      back: order.count - 1,
    }[where];
    if (target === undefined || target === order.index
      || target < 0 || target >= order.count) return false;
    const node = this.scene.nodes[id];
    this.mutate((scene) => {
      const list = order.parentId
        ? scene.nodes[order.parentId].children
        : scene.roots;
      list.splice(order.index, 1);
      list.splice(target, 0, id);
    });
    const label = {
      up: 'Moved up', down: 'Moved down',
      front: 'Brought to front', back: 'Sent to back',
    }[where];
    this.setStatus(`${label}: ${node.name} (${target + 1} of ${order.count})`);
    this.recordDiagnostic('Reorder', 'success',
      `${node.name} (${node.kind}) ${where}: sibling `
      + `${order.index + 1} -> ${target + 1} of ${order.count}`);
    return true;
  }

  // Reparent nodes (outliner drag-and-drop, context-menu Move to
  // Group / Move to Root): into a group, out to the root, or
  // between siblings (parent + insertion index). World transforms
  // are preserved by the model; one undo step; selection lands on
  // the moved nodes. Invalid destinations (own descendant, itself)
  // and no-op landings refuse with status + diagnostic and leave
  // history untouched. Returns the plan (ok/changed/reason).
  moveNodesToParent(ids, parentId = null, index = null) {
    if (ids.some((id) => effectiveLocked(this.scene, id))) {
      const lockedNames = ids
        .filter((id) => effectiveLocked(this.scene, id))
        .map((id) => this.scene.nodes[id]?.name ?? id);
      this.setStatus(`Move refused — ${lockedNames.join(', ')} locked`);
      this.recordDiagnostic('Move to group', 'refused',
        `${lockedNames.join(', ')}: locked`);
      return { ok: false, changed: false, ids: [], reason: 'locked' };
    }
    if (parentId && (isLibraryInstance(this.scene, parentId)
      || isLibraryInternal(this.scene, parentId))) {
      this.setStatus('Move refused — library items are transform-only');
      this.recordDiagnostic('Move to group', 'refused',
        'destination inside a library item');
      return { ok: false, changed: false, ids: [], reason: 'library' };
    }
    const plan = planReparent(this.scene, ids, parentId, index);
    const names = plan.ids.map((id) => this.scene.nodes[id]?.name ?? id);
    const destinationName = parentId
      ? this.scene.nodes[parentId]?.name ?? parentId
      : 'root';
    if (!plan.ok) {
      this.setStatus(`Move refused — ${plan.reason}`);
      this.recordDiagnostic('Move to group', 'refused',
        `${names.join(', ')} -> ${destinationName}: ${plan.reason}`);
      return plan;
    }
    if (!plan.changed) {
      this.setStatus(names.length === 1
        ? `${names[0]} is already there`
        : 'Already there');
      return plan;
    }
    const result = this.mutate((scene) => (
      reparentNodes(scene, plan.ids, parentId, index)
    ));
    this.selectNodes(result.ids);
    const subject = names.length === 1
      ? names[0]
      : `${names.length} items`;
    this.setStatus(parentId
      ? `Moved ${subject} into ${destinationName}`
      : `Moved ${subject} to root`);
    this.recordDiagnostic('Move to group', 'success',
      `${names.join(', ')} -> ${destinationName}`
      + (index === null || index === undefined
        ? '' : ` at position ${result.adjustedIndex + 1}`));
    return result;
  }

  // Context-menu Move to Group targets for the current selection:
  // every group, with the selection's current parent checked (when
  // they share one) and cycle destinations (a selected group or
  // its descendant) disabled. Labels carry the ancestor path so
  // duplicate group names stay distinguishable.
  moveToGroupTargets() {
    const ids = normalizeNodeSelection(this.scene, this.selection.nodes);
    const parents = new Set(ids.map((id) => parentOf(this.scene, id)));
    const currentParent = parents.size === 1 ? [...parents][0] : undefined;
    const pathOf = (id) => {
      const names = [this.scene.nodes[id].name];
      let parent = parentOf(this.scene, id);
      const seen = new Set([id]);
      while (parent && !seen.has(parent)) {
        seen.add(parent);
        names.unshift(this.scene.nodes[parent].name);
        parent = parentOf(this.scene, parent);
      }
      return names.join(' / ');
    };
    return Object.values(this.scene.nodes)
      .filter((node) => node.kind === 'group')
      .map((node) => ({
        id: node.id,
        label: pathOf(node.id),
        checked: currentParent === node.id,
        disabled: !planReparent(this.scene, ids, node.id).ok
          || isLibraryInstance(this.scene, node.id)
          || isLibraryInternal(this.scene, node.id)
          || currentParent === node.id,
      }));
  }

  canMoveSelectionToRoot() {
    const ids = normalizeNodeSelection(this.scene, this.selection.nodes);
    return ids.length > 0
      && ids.some((id) => parentOf(this.scene, id) !== null);
  }

  setSpotlightGrid(enabled) {
    const value = Boolean(enabled);
    if (value === this.spotlightGrid) return;
    this.spotlightGrid = value;
    this.emit('grid'); // panes rebuild grids; app persists it
  }

  // --- transform gizmo --------------------------------------------------------
  // W Move / R Rotate / T Scale (E is Edge mode, so Maya's W/E/R
  // cluster can't be used verbatim); Q or re-pressing the active
  // tool returns to normal select/drag. Arming cleave turns the
  // gizmo off and vice versa — one drag tool at a time.
  setGizmoMode(mode) {
    const next = ['move', 'rotate', 'scale'].includes(mode) ? mode : null;
    const value = next === this.gizmoMode ? null : next;
    if (value === this.gizmoMode) return;
    if (value) { this.disarmCleave(); this.cancelInset(); this.cancelFaceArrowDrag(); }
    this.gizmoMode = value;
    if (!value) this.setGizmoAlignmentSnap(null);
    this.emit('gizmo');
    this.setStatus(value
      ? `${{ move: 'Move', rotate: 'Rotate', scale: 'Scale' }[value]} gizmo`
        + ' — drag a handle (Q for select)'
      : MODE_HINTS[this.mode]);
  }

  // Where the gizmo sits, or null when it shouldn't draw: no
  // selection, a scale gizmo over reference planes only (they size
  // by Width), or move/rotate over locked reference planes only.
  // Move sits at the selection centroid; Rotate/Scale sit at the
  // custom pivot when one is enabled (that is the point they
  // turn/scale about), else the centroid.
  gizmoCentroid() {
    if (!this.gizmoMode) return null;
    if (!this.selection.elements.length && !this.selection.nodes.length) {
      return null;
    }
    if (this.gizmoMode === 'scale' && !this.selection.elements.length
      && !this.selection.nodes.some(
        (id) => nodeVertexTargets(this.scene, id).length,
      )) return null;
    if (this.gizmoMode !== 'scale' && !this.selection.elements.length
      && this.selection.nodes.every((id) => {
        const node = this.scene.nodes[id];
        return !node || (node.kind === 'reference' && node.locked);
      })) return null;
    if (this.gizmoMode !== 'move' && this.pivot.enabled) {
      return [...this.pivot.point];
    }
    return this.selectionCentroidWorld();
  }

  // --- custom pivot -----------------------------------------------------------
  // The enabled pivot point (world), or null when transforms
  // should use the selection centroid.
  pivotPoint() {
    return this.pivot.enabled ? [...this.pivot.point] : null;
  }

  // Centre for rotate/scale of the current selection: the custom
  // pivot when enabled, else the selection centroid.
  transformCentreWorld() {
    return this.pivotPoint() ?? this.selectionCentroidWorld();
  }

  setPivotHot(hot) {
    const value = Boolean(hot);
    if (value === this.pivotHot) return;
    this.pivotHot = value;
    this.emit('pivot');
  }

  // Replace pivot state (toggle, numeric edit, marker drag).
  // Emits 'pivot' so panes redraw the marker/gizmo and the app
  // persists it with the layout. No undo step — editor state.
  setPivot(pivot, { status = null } = {}) {
    const next = normalizePivot(pivot);
    if (JSON.stringify(next) === JSON.stringify(this.pivot)) return false;
    this.pivot = next;
    this.emit('pivot');
    if (status) this.setStatus(status);
    return true;
  }

  togglePivot() {
    if (this.pivot.enabled) {
      return this.setPivot(
        { ...this.pivot, enabled: false },
        { status: 'Custom pivot off — rotating about the selection centroid' },
      );
    }
    // First enable with the point still at its untouched origin
    // default would surprise; seed it from the selection instead
    // when there is one and the point was never moved. A point
    // the user placed (non-origin, or reset keeps it) is kept.
    const untouched = this.pivot.point.every((c) => c === 0);
    const centroid = untouched ? this.selectionCentroidWorld() : null;
    return this.setPivot(
      { enabled: true, point: centroid ?? this.pivot.point },
      { status: 'Custom pivot on — drag the marker or edit Pivot in the inspector' },
    );
  }

  setPivotToSelectionCentroid() {
    const centroid = this.selectionCentroidWorld();
    if (!centroid) {
      this.setStatus('Select something first, then Set Pivot to Selection Centroid');
      this.recordDiagnostic('Set pivot', 'refused', 'nothing selected');
      return false;
    }
    const changed = this.setPivot({ enabled: true, point: centroid });
    this.setStatus(
      `Pivot set to selection centroid ${formatLengthVector(centroid, this.unitSystem)}`,
    );
    this.recordDiagnostic('Set pivot', 'success',
      `pivot = selection centroid ${formatLengthVector(centroid, this.unitSystem)}`);
    return changed;
  }

  // Reset = back to centroid behaviour. The point is kept so
  // re-enabling restores where it was.
  resetPivot() {
    if (!this.pivot.enabled) {
      this.setStatus('Pivot already reset — rotating about the selection centroid');
      return false;
    }
    const changed = this.setPivot({ ...this.pivot, enabled: false });
    this.setStatus('Pivot reset — rotating about the selection centroid');
    this.recordDiagnostic('Reset pivot', 'success',
      'custom pivot disabled; centroid behaviour restored');
    return changed;
  }

  setPivotAxis(axis, value) {
    if (![0, 1, 2].includes(axis) || !Number.isFinite(value)) return false;
    const point = [...this.pivot.point];
    point[axis] = value;
    return this.setPivot({ enabled: true, point });
  }

  canSetOriginToPivot() {
    return this.pivot.enabled && this.selection.nodes.length > 0
      && !this.selection.elements.length
      && !this.selectionLibraryInstanceIds().length;
  }

  // Permanently re-origin the selected node(s) onto the pivot
  // (scene-model setOriginToPivot): origin lands on the pivot,
  // world appearance identical, instances made single-user
  // first. One undo step; already-there is a no-op.
  setOriginToPivotSelected() {
    if (!this.pivot.enabled) {
      this.setStatus('Enable the custom pivot first, then Set Origin to Pivot');
      this.recordDiagnostic('Set origin to pivot', 'refused',
        'custom pivot not enabled');
      return null;
    }
    if (!this.selection.nodes.length || this.selection.elements.length) {
      this.setStatus('Select an object or group first, then Set Origin to Pivot');
      this.recordDiagnostic('Set origin to pivot', 'refused',
        'no node selection');
      return null;
    }
    if (!setOriginToPivotWouldChange(
      this.scene, this.selection.nodes, this.pivot.point,
    )) {
      this.setStatus('Set Origin to Pivot: origin already at the pivot');
      this.recordDiagnostic('Set origin to pivot', 'info',
        'selection already originates at the pivot');
      return { nodes: 0, objects: 0, groups: 0, references: 0, vertices: 0 };
    }
    const result = this.mutate((scene) => setOriginToPivot(
      scene, this.selection.nodes, this.pivot.point,
    ));
    const parts = [
      result.objects && `${result.objects} object(s)`,
      result.groups && `${result.groups} group(s)`,
      result.references && `${result.references} reference plane(s)`,
    ].filter(Boolean);
    this.setStatus(
      `Origin set to pivot on ${parts.join(', ')} — world appearance unchanged`
      + (result.madeSingleUser?.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : ''),
    );
    this.recordDiagnostic('Set origin to pivot', 'success',
      `re-origined ${parts.join(', ')} onto pivot `
      + `${formatLengthVector(this.pivot.point, this.unitSystem)}; `
      + `${result.vertices} vertices rewritten; world unchanged`);
    return result;
  }

  // Selected node ids with descendants of other selected nodes
  // dropped (a group plus its child would transform twice).
  selectedRootIds() {
    return normalizeNodeSelection(this.scene, this.selection.nodes);
  }

  // Library instances in/under the selection. Destructive
  // geometry/material operations refuse when this is non-empty:
  // placed items are transform-only (move/rotate/scale/variant/
  // duplicate/delete/visibility/lock), editing means opening
  // the item JSON directly.
  selectionLibraryInstanceIds() {
    const found = [];
    for (const id of this.selection.nodes) {
      for (const candidate of [id, ...descendantsOf(this.scene, id)]) {
        if (isLibraryInstance(this.scene, candidate)
          && !found.includes(candidate)) found.push(candidate);
      }
    }
    return found;
  }

  refuseLibraryEdit(label) {
    if (!this.selectionLibraryInstanceIds().length) return false;
    this.setStatus(`${label} refused — library items are `
      + 'transform-only; open the item JSON to edit it');
    this.recordDiagnostic(label, 'refused',
      'selection contains a library item');
    return true;
  }

  // Align is available with 2+ node selections and no element
  // selection. Perspective stays enabled so choosing it explains
  // the ortho-only refusal instead of silently greying out.
  canAlignSelected() {
    return !this.selection.elements.length
      && this.selectedRootIds().length >= 2;
  }

  // Align / Center in the active ortho view (model/align.js).
  // Center in View / Center Horizontally / Vertically: the
  // active (last-selected) node moves; every other selected
  // node/group is a stationary reference whose combined world
  // bbox is the target. Align Left/Right/Bottom/Top: almost
  // every selected item moves to the extreme item's screen edge
  // and the extreme item(s) stay. Only the view-plane axes move
  // — depth is untouched. One undo step; already-aligned adds
  // no history; refusals (perspective, <2 selected, element
  // selection, locked mover, overlapping selection) leave
  // scene + history untouched.
  alignSelectedInView(alignment = 'center', view = this.view) {
    const labels = {
      center: 'Center in View',
      'horizontal-min': 'Align Left',
      'horizontal-center': 'Align Center Horizontally',
      'horizontal-max': 'Align Right',
      'vertical-min': 'Align Bottom',
      'vertical-center': 'Align Center Vertically',
      'vertical-max': 'Align Top',
    };
    const label = labels[alignment] ?? 'Align';
    if (this.selection.elements.length) {
      const reason = 'Align works on whole objects — switch to '
        + 'Object mode and select at least two items (for '
        + 'centering, select the reference(s) first and the '
        + 'object to move last)';
      this.setStatus(`Align refused — ${reason}`);
      this.recordDiagnostic(label, 'refused', reason);
      return { ok: false, reason };
    }
    const plan = planAlignInView(
      this.scene,
      this.selection.nodes,
      view,
      alignment,
      this.selection.activeNodeId,
    );
    if (!plan.ok) {
      this.setStatus(`Align refused — ${plan.reason}`);
      this.recordDiagnostic(label, 'refused', plan.reason);
      return plan;
    }
    const viewLabel = view[0].toUpperCase() + view.slice(1);
    if (plan.mode === 'edge') {
      const extremeWord = {
        'horizontal-min': 'leftmost',
        'horizontal-max': 'rightmost',
        'vertical-min': 'bottommost',
        'vertical-max': 'topmost',
      }[alignment];
      const names = plan.moves
        .map((move) => this.scene.nodes[move.id].name);
      const extremeNames = plan.extremeIds
        .map((id) => this.scene.nodes[id].name);
      if (!plan.changed) {
        this.setStatus(
          `${names.length} items are already aligned to the `
          + `${extremeWord} edge in the ${viewLabel} view`,
        );
        this.recordDiagnostic(label, 'info',
          `${names.join(', ')} already share the ${extremeWord} `
          + `edge in ${viewLabel} view`);
        return plan;
      }
      this.mutate((scene) => applyAlignInView(scene, plan));
      const moved = plan.moves.filter((move) => move.delta
        .some((component) => component !== 0));
      this.setStatus(
        `${label}: moved ${moved.length} of ${names.length} `
        + `items to the ${extremeWord} edge in the ${viewLabel} `
        + `view (${extremeNames.join(', ')} unmoved)`,
      );
      this.recordDiagnostic(label, 'success',
        `${names.join(', ')} in ${viewLabel} view; `
        + `${moved.length} moved; extreme unmoved: `
        + `${extremeNames.join(', ')}; other axis and depth `
        + 'untouched');
      return plan;
    }
    const movingName = this.scene.nodes[plan.activeId].name;
    const referenceNames = plan.referenceIds
      .map((id) => this.scene.nodes[id].name);
    const referenceLabel = referenceNames.length === 1
      ? referenceNames[0]
      : `${referenceNames.length} reference objects`;
    if (!plan.changed) {
      this.setStatus(
        `${movingName} is already aligned with ${referenceLabel} `
        + `in the ${viewLabel} view`,
      );
      this.recordDiagnostic(label, 'info',
        `${movingName} already aligned with `
        + `${referenceNames.join(', ')} in ${viewLabel} view`);
      return plan;
    }
    this.mutate((scene) => applyAlignInView(scene, plan));
    const deltaText = formatLengthVector(plan.delta, this.unitSystem);
    this.setStatus(
      `${label}: moved ${movingName} to ${referenceLabel} `
      + `(${viewLabel} view; references unmoved)`,
    );
    this.recordDiagnostic(label, 'success',
      `${movingName} -> ${referenceNames.join(', ')} in `
      + `${viewLabel} view; delta ${deltaText}; depth untouched`);
    return plan;
  }

  // Distribute is available with 3+ node selections and no
  // element selection. Perspective stays enabled so choosing it
  // explains the ortho-only refusal instead of silently greying
  // out (same as Align).
  canDistributeSelected() {
    return !this.selection.elements.length
      && this.selectedRootIds().length >= 3;
  }

  // Distribute Horizontally / Vertically in the active ortho
  // view (model/align.js): every selected item takes part, bbox
  // centres end up evenly spaced along the chosen screen axis
  // (centre-to-centre, not equal gaps), the outermost two never
  // move, and the other view axis + depth are untouched. One
  // undo step; already-even adds no history; refusals
  // (perspective, <3 selected, element selection, ancestor +
  // descendant, locked interior reference) leave scene + history
  // untouched.
  distributeSelectedInView(direction = 'horizontal', view = this.view) {
    const label = direction === 'vertical'
      ? 'Distribute Vertically'
      : 'Distribute Horizontally';
    if (this.selection.elements.length) {
      const reason = 'Distribute works on whole objects — switch '
        + 'to Object mode and select at least three items';
      this.setStatus(`Distribute refused — ${reason}`);
      this.recordDiagnostic(label, 'refused', reason);
      return { ok: false, reason };
    }
    const plan = planDistributeInView(
      this.scene, this.selection.nodes, view, direction,
    );
    if (!plan.ok) {
      this.setStatus(`Distribute refused — ${plan.reason}`);
      this.recordDiagnostic(label, 'refused', plan.reason);
      return plan;
    }
    const names = plan.moves.map((move) => this.scene.nodes[move.id].name);
    const viewLabel = view[0].toUpperCase() + view.slice(1);
    if (!plan.changed) {
      this.setStatus(
        `${names.length} items are already evenly spaced `
        + `${direction}ly in the ${viewLabel} view`,
      );
      this.recordDiagnostic(label, 'info',
        `${names.join(', ')} already evenly spaced in `
        + `${viewLabel} view; outermost unmoved`);
      return plan;
    }
    this.mutate((scene) => applyDistributeInView(scene, plan));
    const moved = plan.moves.filter((move) => move.delta
      .some((component) => component !== 0));
    this.setStatus(
      `${label}: spaced ${names.length} items evenly in the `
      + `${viewLabel} view (outermost unmoved)`,
    );
    this.recordDiagnostic(label, 'success',
      `${names.join(', ')} in ${viewLabel} view; `
      + `${moved.length} moved; centre-to-centre spacing; `
      + 'outermost, other axis and depth untouched');
    return plan;
  }

  // Apply one incremental gizmo drag step transiently (history is
  // begun once by the controller at drag start; autosave rides the
  // 'scene' emit). Transform shapes:
  //   { kind:'move', delta:[x,y,z] }
  //   { kind:'rotate', axis, degrees, centroid }
  //   { kind:'scale', axes:[...], factor, centroid }
  // Element sets transform their deduped vertices about the
  // centroid; nodes translate/rotate as rigid bodies about it and
  // scale by baking vertices (reference planes move/rotate but
  // never scale — Width sizes them; locked planes don't move).
  applyGizmoTransform(transform) {
    const { kind, centroid } = transform;
    let applied = false;
    this.mutateTransient((scene) => {
      if (this.selection.elements.length) {
        const targets = this.elementTargets();
        if (kind === 'move') {
          applied = moveTargetsWorld(scene, targets, transform.delta);
        } else if (kind === 'rotate') {
          applied = rotateTargetsWorld(
            scene, targets, centroid, transform.axis, transform.degrees,
          );
        } else if (kind === 'scale') {
          applied = transform.axes.every((axis) => scaleTargetsWorld(
            scene, targets, centroid, axis, transform.factor,
          ));
        }
        return;
      }
      const roots = this.selectedRootIds().filter((id) => {
        const node = scene.nodes[id];
        return node && !(node.kind === 'reference' && node.locked);
      });
      if (kind === 'move') {
        for (const id of roots) translateNodeWorld(scene, id, transform.delta);
        applied = roots.length > 0;
      } else if (kind === 'rotate') {
        applied = roots.map((id) => rotateNodeWorldAbout(
          scene, id, centroid, transform.axis, transform.degrees,
        )).some(Boolean);
      } else if (kind === 'scale') {
        // Library instances scale via their group scale (variant
        // switch keeps it); ordinary targets bake vertices.
        const instances = roots.filter(
          (id) => isLibraryInstance(scene, id),
        );
        const targets = roots
          .filter((id) => !isLibraryInstance(scene, id))
          .flatMap((id) => nodeVertexTargets(scene, id));
        applied = (targets.length > 0 || instances.length > 0)
          && transform.axes.every((axis) => {
            const baked = !targets.length || scaleTargetsWorld(
              scene, targets, centroid, axis, transform.factor,
            );
            for (const id of instances) {
              this.scaleLibraryInstance(scene, id, axis,
                transform.factor, centroid);
            }
            return baked;
          });
      }
    });
    return applied;
  }

  // Snapshot for Escape-cancels-the-drag: an exact clone (the
  // serialized history form rounds coordinates; cancelling must
  // restore the scene bit-for-bit).
  beginGizmoDrag() {
    return syncSharedMeshes(JSON.parse(JSON.stringify(this.scene)));
  }

  cancelGizmoDrag(snapshot, historyBegun) {
    this.scene = snapshot;
    if (historyBegun) this.undoStack.pop();
    this.pruneMaterialSelection();
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
  }

  // Drag finished: one more 'scene' emit so autosave schedules
  // from the final state even if the last transient emit was
  // already debounced away.
  commitGizmoDrag() {
    this.emit('scene');
  }

  // Publish/clear the Shift alignment snap markers (deduped so
  // pointermove streams don't re-render every pane per pixel).
  setGizmoAlignmentSnap(alignments) {
    const value = alignments?.length ? alignments : null;
    if (JSON.stringify(value) === JSON.stringify(this.gizmoAlignmentSnap)) {
      return;
    }
    this.gizmoAlignmentSnap = value;
    this.emit('gizmo-snap');
  }

  setExtrudeDistance(distance) {
    this.extrudeDistance = distance;
    this.emit('grid'); // options bar re-renders its inputs
  }

  // --- selection --------------------------------------------------------------
  selectNodes(ids, { additive = false } = {}) {
    // Locked nodes (own flag or locked ancestor group) never
    // enter the selection — every route (viewport, marquee,
    // outliner, internal follow-ups) funnels through here.
    const selectable = ids.filter(
      (id) => this.scene.nodes[id] && !effectiveLocked(this.scene, id),
    );
    const nodes = additive
      ? [...this.selection.nodes, ...selectable]
      : [...selectable];
    // An ancestor covers its subtree: never keep both, or move /
    // delete / duplicate would act on the descendant twice.
    const normalized = normalizeNodeSelection(this.scene, nodes);
    // Active = last node handed in that survives normalization
    // (the last one the user selected/touched; Align moves it).
    // An additive call with nothing new keeps the previous active.
    const touched = [...selectable].reverse()
      .find((id) => normalized.includes(id));
    this.selection = makeSelection(
      normalized,
      [],
      touched ?? (additive ? this.selection.activeNodeId : undefined),
    );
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
    if (!this.scene.nodes[id] || effectiveLocked(this.scene, id)) return;
    const covering = this.selection.nodes.find(
      (selected) => selected !== id
        && descendantsOf(this.scene, selected).includes(id),
    );
    const nodes = covering || this.selection.nodes.includes(id)
      ? [...this.selection.nodes]
      : [...this.selection.nodes.filter(
        (selected) => !descendantsOf(this.scene, id).includes(selected),
      ), id];
    // Last touched wins as active; a covered child activates the
    // selected ancestor that covers it.
    this.selection = makeSelection(
      nodes, element ? [element] : [], covering ?? id,
    );
    this.emit('selection');
  }

  toggleNode(id) {
    if (!this.scene.nodes[id]) return;
    if (effectiveLocked(this.scene, id)
      && !this.selection.nodes.includes(id)) return;
    let nodes;
    if (this.selection.nodes.includes(id)) {
      nodes = this.selection.nodes.filter((n) => n !== id);
    } else if (this.selection.nodes.some(
      (selected) => descendantsOf(this.scene, selected).includes(id),
    )) {
      // Shift-clicking a child of a selected group drills into it:
      // the group selection is replaced by the child, so siblings
      // inside the group can then be shift-selected and subgrouped.
      nodes = [
        ...this.selection.nodes.filter(
          (selected) => !descendantsOf(this.scene, selected).includes(id),
        ),
        id,
      ];
    } else {
      nodes = [...this.selection.nodes, id];
    }
    const normalized = normalizeNodeSelection(this.scene, nodes);
    this.selection = makeSelection(
      normalized,
      [],
      // Adding/drilling in activates the toggled node; removing
      // the active node falls back to the last remaining one.
      normalized.includes(id) ? id : this.selection.activeNodeId,
    );
    this.emit('selection');
  }

  clearSelection() {
    this.selection = emptySelection();
    this.emit('selection');
  }

  // Element selection (vertex/edge/face) also selects the owning
  // object(s): `nodes` mirrors the element owners so the outliner,
  // active-vertex rule and object actions stay in sync.
  selectElements(elements, { additive = false } = {}) {
    const selectable = elements.filter(
      (el) => !effectiveLocked(this.scene, el.nodeId),
    );
    const merged = (additive
      ? [...this.selection.elements, ...selectable]
      : [...selectable])
      .filter((el) => !effectiveLocked(this.scene, el.nodeId));
    const owners = [...new Set(merged.map((el) => el.nodeId))];
    const lastTouched = [...selectable].reverse()
      .find((el) => owners.includes(el.nodeId))?.nodeId;
    const selection = makeSelection(
      owners,
      merged,
      lastTouched ?? (additive ? this.selection.activeNodeId : undefined),
    );
    this.selection = selection;
    this.emit('selection');
  }

  selectElement(kind, element) {
    if (!element) {
      this.selection = makeSelection(
        this.selection.nodes, [], this.selection.activeNodeId,
      );
      this.emit('selection');
      return;
    }
    this.selectElements([{ kind, ...element }]);
  }

  isElementSelected(element) {
    const key = elementKey(element);
    return this.selection.elements.some((el) => elementKey(el) === key);
  }

  // Shift-click: add the element, or remove it if already in the set.
  toggleElement(element) {
    const key = elementKey(element);
    const elements = this.isElementSelected(element)
      ? this.selection.elements.filter((el) => elementKey(el) !== key)
      : [...this.selection.elements, element];
    this.selectElements(elements);
  }

  // Marquee result: element sets in element modes, node ids in
  // Object mode. Additive (Shift) unions with the current selection.
  applyMarquee({ elements = null, nodeIds = null } = {}, { additive = false } = {}) {
    if (elements) {
      this.selectElements(elements, { additive });
      return this.selection.elements.length;
    }
    this.selectNodes(nodeIds ?? [], { additive });
    return this.selection.nodes.length;
  }

  pruneMaterialSelection() {
    ensureSceneMaterials(this.scene);
    if (!this.scene.materials[this.selectedMaterialId]) {
      this.selectedMaterialId = Object.keys(this.scene.materials)[0] ?? null;
    }
  }

  pruneSelection() {
    const exists = (id) => Boolean(this.scene.nodes[id])
      && !effectiveLocked(this.scene, id);
    const nodes = this.selection.nodes.filter(exists);
    const elements = this.selection.elements.filter((el) => {
      const node = this.scene.nodes[el.nodeId];
      if (node?.kind !== 'object') return false;
      if (effectiveLocked(this.scene, el.nodeId)) return false;
      if (el.kind === 'vertex') return el.index < node.mesh.vertices.length;
      if (el.kind === 'face') return el.index < node.mesh.faces.length;
      return el.a < node.mesh.vertices.length && el.b < node.mesh.vertices.length;
    });
    // Element owners stay in `nodes` (active-vertex rule reads it);
    // a vertex whose owner was deleted is already filtered above.
    const owners = elements.map((el) => el.nodeId);
    this.selection = makeSelection(
      elements.length
        ? [...nodes, ...owners]
        : normalizeNodeSelection(this.scene, nodes),
      elements,
      this.selection.activeNodeId,
    );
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
    if (this.insetArmed) this.cancelInset();
    if (this.faceArrowDrag) this.cancelFaceArrowDrag();
    if (!this.undoStack.length) return;
    const beforeIds = new Set(Object.keys(this.scene.nodes));
    this.redoStack.push(serializeScene(this.scene));
    this.scene = deserializeScene(this.undoStack.pop());
    this.joinCreatedToIsolation(beforeIds);
    this.pruneMaterialSelection();
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
    this.recordDiagnostic('Undo', 'success',
      `${this.undoStack.length} undo step(s) left`);
  }

  redo() {
    if (this.insetArmed) this.cancelInset();
    if (this.faceArrowDrag) this.cancelFaceArrowDrag();
    if (!this.redoStack.length) return;
    const beforeIds = new Set(Object.keys(this.scene.nodes));
    this.undoStack.push(serializeScene(this.scene));
    this.scene = deserializeScene(this.redoStack.pop());
    this.joinCreatedToIsolation(beforeIds);
    this.pruneMaterialSelection();
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
    this.recordDiagnostic('Redo', 'success',
      `${this.redoStack.length} redo step(s) left`);
  }

  // Run a scene mutation as one undoable step. Transactional: a
  // throwing mutation restores the exact pre-mutation scene and
  // history, so a refused action (e.g. grouping one item) never
  // leaves a phantom undo step or a half-applied scene.
  // Nodes an edit/history step created while isolated join the
  // isolated set, so they do not vanish as they are made.
  joinCreatedToIsolation(beforeIds) {
    if (!this.isolation) return;
    const created = Object.keys(this.scene.nodes)
      .filter((id) => !beforeIds.has(id));
    this.isolation = addCreatedToIsolation(
      this.scene, this.isolation, created,
    );
  }

  mutate(fn) {
    const beforeIds = new Set(Object.keys(this.scene.nodes));
    const snapshot = JSON.parse(JSON.stringify(this.scene));
    const sharedBefore = captureSharedMeshState(this.scene);
    const linkedBefore = captureLinkedGroupState(this.scene);
    const redoStack = this.redoStack;
    this.beginHistory();
    let result;
    try {
      result = fn(this.scene);
    } catch (error) {
      // JSON snapshot broke shared references; re-share instances.
      this.scene = syncSharedMeshes(snapshot);
      this.undoStack.pop();
      this.redoStack = redoStack;
      this.pruneMaterialSelection();
      this.pruneSelection();
      throw error;
    }
    // Instance edits propagate: whichever instance the mutation
    // replaced mesh/material/params on becomes canonical.
    syncSharedMeshes(this.scene, sharedBefore);
    // Linked-group structure edits propagate to the other copies
    // (add/remove/rename/reparent inside one copy), then re-share
    // any meshes the propagation cloned in.
    if (syncLinkedGroups(this.scene, linkedBefore)) {
      syncSharedMeshes(this.scene);
    }
    this.reportClearedPrimitives(clearStalePrimitiveParams(this.scene));
    const repairSummary = hierarchyRepairSummary(
      repairSceneHierarchy(this.scene),
    );
    if (repairSummary) {
      this.recordDiagnostic('Hierarchy repair', 'success', repairSummary);
    }
    this.joinCreatedToIsolation(beforeIds);
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    return result;
  }

  // Mutation during a drag: history was already begun at drag start.
  mutateTransient(fn) {
    const sharedBefore = captureSharedMeshState(this.scene);
    const linkedBefore = captureLinkedGroupState(this.scene);
    fn(this.scene);
    syncSharedMeshes(this.scene, sharedBefore);
    if (syncLinkedGroups(this.scene, linkedBefore)) {
      syncSharedMeshes(this.scene);
    }
    this.reportClearedPrimitives(clearStalePrimitiveParams(this.scene));
    this.emit('scene');
  }

  // A vertex/element edit (or any mesh change that breaks the
  // generated grid/disc) turns a parametric Plane/Circle into a
  // plain mesh: params cleared, segment fields disappear. Axis
  // scaling (Dimensions/Scale) keeps the normalized grid, so it
  // stays parametric. Reported once, at the edit that breaks it.
  reportClearedPrimitives(cleared) {
    for (const { name, type } of cleared) {
      this.recordDiagnostic('Parametric primitive', 'success',
        `${name} (${type ?? 'unknown'}) edited — `
        + 'segment params cleared, now a plain mesh');
      this.setStatus(
        `${name} is now a plain mesh (parametric segments cleared)`);
    }
  }

  // File > New Scene: back to the starter scene. Undoable (the
  // previous scene is on the undo stack), and the 'scene' emit
  // autosaves the starter scene over the old autosave, so a
  // refresh keeps the new scene rather than resurrecting the old.
  newScene() {
    this.cancelInset();
    this.cancelFaceArrowDrag();
    this.disarmCleave();
    this.clearIsolationForSceneReplace();
    this.beginHistory();
    this.scene = createStarterScene();
    this.primitiveAddSequence = 0;
    ensureSceneMaterials(this.scene);
    this.selectedMaterialId = Object.keys(this.scene.materials)[0] ?? null;
    this.selection = emptySelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
    this.setStatus('New scene (Ctrl+Z restores the previous one)');
    this.recordDiagnostic('New scene', 'success',
      'starter scene; previous scene on the undo stack');
  }

  // --- scene actions --------------------------------------------------------------
  // Every Add primitive lands within the active pane's current
  // view (add-placement.js): centred first, successive adds
  // stepping sideways, grounded when the ground is in frame.
  addBox() { return this.addPrimitive(addBox); }

  addSphere() { return this.addPrimitive(addSphere); }

  addCylinder() { return this.addPrimitive(addCylinder); }

  // Plane/Circle are ground primitives: they land on y = 0
  // (their mesh is the XZ plane), not centred at y = 1.
  addPlane() {
    return this.addPrimitive(addPlane, { centerY: 0, halfHeight: 0 });
  }

  addCircle() {
    return this.addPrimitive(addCircle, { centerY: 0, halfHeight: 0 });
  }

  // Human scale figure: lands standing on y = 0 at the active
  // pane's view centre (so it is in the current view wherever
  // the camera is), successive figures stepping sideways along
  // the view's right so an adult and a child don't stack.
  addFigure(variant = 'adult') {
    const kind = figureVariant({ variant });
    const info = this.activePaneInfo?.()
      ?? { center: [0, 0, 0] };
    const center = info.center ?? [0, 0, 0];
    const right = info.u ?? info.cameraRight ?? [1, 0, 0];
    const horizontal = Math.hypot(right[0], right[2]) > 1e-9
      ? [right[0], 0, right[2]] : [1, 0, 0];
    const length = Math.hypot(...horizontal) || 1;
    const existing = Object.values(this.scene.nodes)
      .filter((node) => node.kind === 'figure').length;
    const step = [0, 0.65, -0.65, 1.3, -1.3][existing % 5];
    const position = [
      center[0] + (horizontal[0] / length) * step,
      0,
      center[2] + (horizontal[2] / length) * step,
    ];
    const id = this.mutate((scene) => addFigure(scene, {
      variant: kind, position,
    }));
    this.selectNodes([id]);
    const node = this.scene.nodes[id];
    this.setStatus(
      `Added ${node.name} (${this.lengthText(node.height)} tall) `
      + '— drag to position, set height in the inspector',
    );
    this.recordDiagnostic('Add figure', 'success',
      `${node.name}: ${kind}, ${this.lengthText(node.height)} tall `
      + `at [${position.map((c) => c.toFixed(2)).join(', ')}]`);
    return id;
  }

  addAdultFigure() { return this.addFigure('adult'); }

  addChildFigure() { return this.addFigure('child'); }

  // Inspector height edit for a figure. One undo step; invalid
  // or unchanged heights add no history. Width follows the
  // variant proportions (figure.js).
  setFigureHeight(id, height) {
    const node = this.scene.nodes[id];
    if (node?.kind !== 'figure'
      || !Number.isFinite(height) || height <= 0) return false;
    const next = normalizeFigure({ ...node, height }).height;
    if (Math.abs(next - node.height) <= 1e-12) return false;
    this.mutate((scene) => {
      scene.nodes[id].height = next;
    });
    this.setStatus(
      `${node.name}: height ${this.lengthText(next)}`,
    );
    this.recordDiagnostic('Figure height', 'success',
      `${node.name} (${node.variant}) height `
      + `${this.lengthText(node.height)} -> ${this.lengthText(next)}`);
    return true;
  }

  resetFigureHeight(id) {
    const node = this.scene.nodes[id];
    if (node?.kind !== 'figure') return false;
    return this.setFigureHeight(
      id, FIGURE_DEFAULT_HEIGHTS[figureVariant(node)],
    );
  }

  addPrimitive(factory, { centerY = 1, halfHeight = 1 } = {}) {
    let info = null;
    try {
      info = this.activePaneInfo?.() ?? null;
    } catch {
      info = null;
    }
    const position = primitivePlacement(info, {
      centerY,
      halfHeight,
      sequence: this.primitiveAddSequence,
    });
    const id = this.mutate((scene) => factory(scene, { position }));
    this.primitiveAddSequence += 1;
    this.selectNodes([id]);
    this.setStatus(`Added ${this.scene.nodes[id].name}`);
    this.recordDiagnostic('Add primitive', 'success',
      `${this.scene.nodes[id].name} at `
      + `[${position.map((c) => c.toFixed(2)).join(', ')}]`
      + (info ? ` in the ${info.view ?? 'active'} view` : ''));
    return id;
  }

  // Wall In reference: the single selected object/group and its
  // world bbox, or null. The dialog plans against these bounds
  // so refusals show before anything is generated.
  wallInReference() {
    if (this.mode !== 'object' || this.selection.nodes.length !== 1) {
      return null;
    }
    const [id] = this.selection.nodes;
    const node = this.scene.nodes[id];
    if (!node || node.kind === 'reference') return null;
    const bounds = nodeBoundsWorld(this.scene, id);
    if (!bounds) return null;
    return { id, name: node.name, bounds };
  }

  canWallInSelected() {
    return Boolean(this.wallInReference());
  }

  // Generate the wall/ceiling/floor boxes around the selected
  // reference (wall-in.js). Validated before mutating, so a
  // refusal adds no history; success is one undo step and the
  // selection lands on the new "<reference> Walls" group.
  wallInSelected(options = {}) {
    const reference = this.wallInReference();
    if (!reference) {
      this.setStatus('Select one object or group first, then Wall In');
      this.recordDiagnostic('Wall In', 'refused',
        'no single object/group selected');
      return null;
    }
    const plan = planWallIn(reference.bounds, options);
    if (plan.error) {
      this.setStatus(`Wall In refused — ${plan.error}`);
      this.recordDiagnostic('Wall In', 'refused', plan.error);
      return null;
    }
    const result = this.mutate(
      (scene) => generateWallIn(scene, reference.id, options),
    );
    if (!result || result.error) {
      this.setStatus(`Wall In refused — ${result?.error ?? 'failed'}`);
      this.recordDiagnostic('Wall In', 'refused',
        result?.error ?? 'failed');
      return null;
    }
    this.selectNodes([result.groupId]);
    const names = result.specs.map((spec) => spec.name).join(', ');
    this.setStatus(
      `Walled in ${reference.name}: ${names} `
      + `(${this.lengthText(result.thickness)} thick, `
      + `${result.placement}) in ${result.groupName}`,
    );
    this.recordDiagnostic('Wall In', 'success',
      `${result.groupName}: ${names}; `
      + `${this.lengthText(result.thickness)} thick, `
      + `${result.placement} the ${reference.name} bounds`);
    return result;
  }

  // Inspector segment edit for a parametric Plane/Circle:
  // regenerates the grid/disc at the current size. One undo
  // step per committed change; a no-change or non-parametric
  // node adds no history.
  setPrimitiveSegments(id, patch) {
    const node = this.scene.nodes[id];
    const current = normalizePrimitiveParams(node?.primitive);
    if (!current || !isParametricPrimitiveIntact(node)) return false;
    if (Object.values(patch ?? {}).some(
      (value) => !Number.isFinite(Number(value)))) return false;
    const next = normalizePrimitiveParams({ ...current, ...patch });
    if (!next || JSON.stringify(next) === JSON.stringify(current)) {
      return false;
    }
    const applied = this.mutate(
      (scene) => regeneratePrimitive(scene, id, patch),
    );
    if (!applied) return false;
    const detail = applied.type === 'plane'
      ? `${applied.widthSegments} × ${applied.depthSegments} segments`
      : `${applied.segments} segments`;
    this.setStatus(`${node.name}: ${detail}`);
    this.recordDiagnostic('Parametric primitive', 'success',
      `${node.name} regenerated at ${detail}`);
    return true;
  }

  // Make an object or group a mask for a target object/group (or
  // clear with null). A group mask's volume is its descendant
  // objects. Rendered panes then draw target-minus-mask and hide
  // the mask; Solids/Wireframe keep showing both for positioning.
  setMaskFor(maskId, targetId) {
    const mask = this.scene.nodes[maskId];
    if (!mask || mask.kind === 'reference' || mask.kind === 'figure') return;
    if (isLibraryInstance(this.scene, maskId)
      || isLibraryInternal(this.scene, maskId)) {
      this.setStatus('Library items are transform-only — '
        + 'they cannot be Mask/Intersection volumes');
      return;
    }
    // Reference planes can be neither masks nor mask targets, and
    // a group cannot mask its own descendant (part of its volume).
    if (targetId && (targetId === maskId || !this.scene.nodes[targetId]
      || ['reference', 'figure'].includes(this.scene.nodes[targetId].kind)
      || descendantsOf(this.scene, maskId).includes(targetId))) return;
    if ((mask.maskFor ?? null) === (targetId ?? null)) return;
    this.mutate((scene) => {
      scene.nodes[maskId].maskFor = targetId ?? null;
      if (targetId) scene.nodes[maskId].intersectFor = null;
    });
    this.setStatus(targetId
      ? `${mask.name} is now a mask for ${this.scene.nodes[targetId].name} `
        + '(cut shown in Rendered panes)'
      : `${mask.name} is no longer a mask`);
  }

  // Bake a mask permanently into its target (mesh replaced in
  // place, mask removed, one undo step). Selection lands on the
  // baked target — or its parent group when the mask swallowed it.
  bakeMask(maskId) {
    if (isLibraryInstance(this.scene, maskId)
      || isLibraryInternal(this.scene, maskId)
      || isLibraryInstance(
        this.scene, booleanAssignmentFor(this.scene, maskId)?.targetId,
      )) {
      this.setStatus('Bake refused — library items are transform-only');
      return null;
    }
    if (!isMask(this.scene, maskId)) {
      this.recordDiagnostic('Bake mask', 'refused', 'selection is not a mask');
      return null;
    }
    const modifierId = booleanAssignmentFor(this.scene, maskId).modifierId;
    const maskName = this.scene.nodes[modifierId].name;
    const targetId = booleanAssignmentFor(this.scene, maskId).targetId;
    const targetName = this.scene.nodes[targetId].name;
    const targetParent = parentOf(this.scene, targetId);
    const result = this.mutate((scene) => bakeMask(scene, maskId));
    if (!result) {
      this.recordDiagnostic('Bake mask', 'failed',
        `${maskName} into ${targetName}: no result`);
      return null;
    }
    this.recordDiagnostic('Bake mask', 'success',
      `${maskName} into ${targetName}: ${result.outcome}`
      + (result.madeSingleUser?.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : '')
      + (result.cleanedIds?.length
        ? '; overlapping shells self-unioned before subtract' : ''));
    this.selectAfterBake(targetId, targetParent);
    this.setStatus(result.outcome === 'no-intersection'
      ? `${maskName} did not intersect ${targetName}; mask removed, target unchanged`
      : result.outcome === 'swallowed' && !this.scene.nodes[targetId]
        ? `${maskName} swallowed ${targetName}; both removed`
        : `Baked ${maskName} into ${targetName}; mask removed`);
    return result;
  }

  // Bake every mask directly targeting this object/group at once.
  bakeAllMasks(targetId) {
    if (isLibraryInstance(this.scene, targetId)) {
      this.setStatus('Bake refused — library items are transform-only');
      return null;
    }
    const target = this.scene.nodes[targetId];
    const maskCount = Object.values(this.scene.nodes)
      .filter((node) => node.kind !== 'reference' && node.kind !== 'figure'
        && node.maskFor === targetId).length;
    if (!target || !maskCount) {
      this.recordDiagnostic('Bake all masks', 'refused',
        'no masks target the selection');
      return null;
    }
    const targetParent = parentOf(this.scene, targetId);
    const result = this.mutate((scene) => bakeAllMasks(scene, targetId));
    if (!result) {
      this.recordDiagnostic('Bake all masks', 'failed',
        `${maskCount} mask(s) into ${target.name}: no result`);
      return null;
    }
    this.recordDiagnostic('Bake all masks', 'success',
      `${maskCount} mask(s) into ${target.name}: ${result.outcome}`
      + (result.madeSingleUser?.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : '')
      + (result.cleanedIds?.length
        ? '; overlapping shells self-unioned before subtract' : ''));
    this.selectAfterBake(targetId, targetParent);
    const masksLabel = maskCount === 1 ? '1 mask' : `${maskCount} masks`;
    this.setStatus(result.outcome === 'no-intersection'
      ? `No mask intersected ${target.name}; ${masksLabel} removed, target unchanged`
      : result.outcome === 'swallowed' && !this.scene.nodes[targetId]
        ? `${masksLabel} swallowed ${target.name}; all removed`
        : `Baked ${masksLabel} into ${target.name}; masks removed`);
    return result;
  }

  // Make an object or group an Intersection volume for a target
  // (or clear with null): a group volume keeps the part of the
  // target inside any descendant object. Rendered panes hide the
  // volume; Solids/Wireframe ghost it.
  setIntersectFor(volumeId, targetId) {
    const volume = this.scene.nodes[volumeId];
    if (!volume || volume.kind === 'reference' || volume.kind === 'figure') return;
    if (isLibraryInstance(this.scene, volumeId)
      || isLibraryInternal(this.scene, volumeId)) {
      this.setStatus('Library items are transform-only — '
        + 'they cannot be Mask/Intersection volumes');
      return;
    }
    if (targetId && (targetId === volumeId || !this.scene.nodes[targetId]
      || ['reference', 'figure'].includes(this.scene.nodes[targetId].kind)
      || descendantsOf(this.scene, volumeId).includes(targetId))) return;
    if ((volume.intersectFor ?? null) === (targetId ?? null)) return;
    this.mutate((scene) => {
      scene.nodes[volumeId].intersectFor = targetId ?? null;
      if (targetId) scene.nodes[volumeId].maskFor = null;
    });
    this.setStatus(targetId
      ? `${volume.name} is now an Intersection volume for `
        + `${this.scene.nodes[targetId].name} `
        + '(only the inside shows in Rendered panes)'
      : `${volume.name} is no longer an Intersection volume`);
  }

  // Bake an Intersection volume permanently into its target.
  bakeIntersection(volumeId) {
    if (isLibraryInstance(this.scene, volumeId)
      || isLibraryInternal(this.scene, volumeId)
      || isLibraryInstance(
        this.scene,
        booleanAssignmentFor(this.scene, volumeId)?.targetId,
      )) {
      this.setStatus('Bake refused — library items are transform-only');
      return null;
    }
    if (!isIntersection(this.scene, volumeId)) {
      this.recordDiagnostic('Bake Intersection', 'refused',
        'selection is not an Intersection volume');
      return null;
    }
    const modifierId = booleanAssignmentFor(this.scene, volumeId).modifierId;
    const volumeName = this.scene.nodes[modifierId].name;
    const targetId = booleanAssignmentFor(this.scene, volumeId).targetId;
    const targetName = this.scene.nodes[targetId].name;
    const targetParent = parentOf(this.scene, targetId);
    const result = this.mutate((scene) => bakeIntersection(scene, volumeId));
    if (!result) {
      this.recordDiagnostic('Bake Intersection', 'failed',
        `${volumeName} into ${targetName}: no result`);
      return null;
    }
    this.recordDiagnostic('Bake Intersection', 'success',
      `${volumeName} into ${targetName}: ${result.outcome}`
      + (result.madeSingleUser?.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : ''));
    this.selectAfterBake(targetId, targetParent);
    this.setStatus(result.outcome === 'contained'
      ? `${targetName} was already inside ${volumeName}; `
        + 'Intersection removed, target unchanged'
      : result.outcome === 'empty' && !this.scene.nodes[targetId]
        ? `${targetName} had nothing inside ${volumeName}; both removed`
        : `Baked ${volumeName} into ${targetName}; Intersection removed`);
    return result;
  }

  // Bake every Intersection volume directly targeting this node.
  bakeAllIntersections(targetId) {
    if (isLibraryInstance(this.scene, targetId)) {
      this.setStatus('Bake refused — library items are transform-only');
      return null;
    }
    const target = this.scene.nodes[targetId];
    const count = Object.values(this.scene.nodes)
      .filter((node) => node.kind !== 'reference' && node.kind !== 'figure'
        && node.intersectFor === targetId).length;
    if (!target || !count) {
      this.recordDiagnostic('Bake all Intersections', 'refused',
        'no Intersection volumes target the selection');
      return null;
    }
    const targetParent = parentOf(this.scene, targetId);
    const result = this.mutate(
      (scene) => bakeAllIntersections(scene, targetId),
    );
    if (!result) {
      this.recordDiagnostic('Bake all Intersections', 'failed',
        `${count} Intersection(s) into ${target.name}: no result`);
      return null;
    }
    this.recordDiagnostic('Bake all Intersections', 'success',
      `${count} Intersection(s) into ${target.name}: ${result.outcome}`
      + (result.madeSingleUser?.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : ''));
    this.selectAfterBake(targetId, targetParent);
    const label = count === 1 ? '1 Intersection' : `${count} Intersections`;
    this.setStatus(result.outcome === 'contained'
      ? `${target.name} was already inside; ${label} removed, target unchanged`
      : result.outcome === 'empty' && !this.scene.nodes[targetId]
        ? `${target.name} had nothing inside; all removed`
        : `Baked ${label} into ${target.name}; Intersections removed`);
    return result;
  }

  selectAfterBake(targetId, targetParent) {
    if (this.scene.nodes[targetId]) this.selectNodes([targetId]);
    else if (targetParent && this.scene.nodes[targetParent]) {
      this.selectNodes([targetParent]);
    } else this.clearSelection();
  }

  // Scale a library instance about a world centroid along one
  // world axis: group scale multiplies, origin shifts so the
  // centroid stays put. Geometry untouched — variant switches
  // reapply the same scale.
  scaleLibraryInstance(scene, id, axis, factor, centroid) {
    const node = scene.nodes[id];
    if (!node?.library || !(factor > 0)) return false;
    const scale = [...(node.scale ?? [1, 1, 1])];
    scale[axis] *= factor;
    node.scale = scale;
    const origin = worldPosition(scene, id);
    // Origin moves toward/away from centroid by the same factor
    // the subtree scales, keeping the centroid fixed.
    const delta = [0, 0, 0];
    delta[axis] = (origin[axis] - centroid[axis]) * (factor - 1);
    if (delta[axis]) translateNodeWorld(scene, id, delta);
    return true;
  }

  // --- library items ---------------------------------------------------------
  // Export capture: single selected object/group (or, in an item
  // editing scene, the selection / whole scene root). Returns
  // the item; the app downloads it and saves it to the local
  // library. A selected placed instance re-exports its embedded
  // item (metadata edits applied, dates bumped).
  libraryExportSource() {
    const single = this.selection.nodes.length === 1
      ? this.selection.nodes[0] : null;
    if (single && isLibraryInstance(this.scene, single)) {
      return { instanceId: single, rootId: null };
    }
    if (single && !['reference', 'figure'].includes(
      this.scene.nodes[single]?.kind,
    ) && !isLibraryInternal(this.scene, single)) {
      return { instanceId: null, rootId: single };
    }
    if (this.scene.librarySource && this.scene.roots.length === 1) {
      return { instanceId: null, rootId: this.scene.roots[0] };
    }
    return null;
  }

  canExportLibraryItem() {
    return Boolean(this.libraryExportSource());
  }

  exportLibraryItem(metadata = {}, variantName = 'Default') {
    const source = this.libraryExportSource();
    if (!source) {
      this.setStatus('Select one object or group first, '
        + 'then Export Library Item');
      this.recordDiagnostic('Export library item', 'refused',
        'no single object/group selected');
      return null;
    }
    let item;
    if (source.instanceId) {
      const stamp = this.scene.nodes[source.instanceId].library;
      const embedded = itemFromInstanceStamp(stamp);
      item = {
        ...embedded,
        metadata: {
          ...embedded.metadata, ...metadata,
          id: embedded.metadata.id,
          createdAt: embedded.metadata.createdAt,
          updatedAt: new Date().toISOString(),
        },
      };
    } else {
      item = createLibraryItem(
        this.scene, source.rootId, metadata, {
          variantName,
          existing: this.scene.librarySource?.item ?? null,
        },
      );
      // Keep the editing scene's source current so a second
      // export/add-variant builds on this one.
      if (this.scene.librarySource) {
        this.scene.librarySource = {
          item: JSON.parse(JSON.stringify(item)),
          editingVariantId: this.scene.librarySource.editingVariantId,
        };
      }
    }
    this.setStatus(`Library item “${item.metadata.name}” exported `
      + `(${item.variants.length} variant(s))`);
    this.recordDiagnostic('Export library item', 'success',
      `${item.metadata.name} [${item.metadata.id}] `
      + `category “${item.metadata.category || '—'}”, `
      + `${item.variants.length} variant(s), `
      + `${item.materials.length} material(s)`);
    return item;
  }

  // Capture the current subtree as another variant of the item
  // being edited (or of a fresh export). Returns the item.
  addLibraryVariant(variantName, metadata = {}) {
    if (!this.scene.librarySource && !this.canExportLibraryItem()) {
      this.setStatus('Open a library item (or select an object) '
        + 'first, then Add Variant');
      return null;
    }
    return this.exportLibraryItem(metadata, variantName);
  }

  // Place item(s) in the current view, staggered so a pack does
  // not stack. One undo step for the whole import; selection
  // lands on the placed instance(s).
  importLibraryItems(items) {
    if (!items?.length) return [];
    const info = this.activePaneInfo?.() ?? null;
    const center = info?.center ?? [0, 0, 0];
    const ids = this.mutate((scene) => items.map((item, index) => (
      placeLibraryItem(scene, item, {
        position: [
          center[0] + index * 1.5, center[1], center[2] + index * 1.5,
        ],
      })
    )));
    this.selectNodes(ids);
    const names = ids.map((id) => this.scene.nodes[id].name);
    this.setStatus(ids.length === 1
      ? `Placed library item ${names[0]} — transform-only, `
        + 'switch variants in the inspector'
      : `Placed ${ids.length} library items: ${names.join(', ')}`);
    this.recordDiagnostic('Import library item', 'success',
      `placed ${names.join(', ')}`);
    return ids;
  }

  importLibraryFile(text) {
    return this.importLibraryItems(parseLibraryFile(text));
  }

  // Inspector variant dropdown: clean subtree swap under the
  // instance's existing transform, one undo step.
  setLibraryVariant(instanceId, variantId) {
    const node = this.scene.nodes[instanceId];
    if (!node?.library) return false;
    if (node.library.variantId === variantId) return false;
    const changed = this.mutate((scene) => (
      switchLibraryVariant(scene, instanceId, variantId)
    ));
    if (!changed) return false;
    const variant = this.scene.nodes[instanceId].library.variants
      .find((entry) => entry.id === variantId);
    this.setStatus(`${node.name}: variant ${variant?.name ?? variantId}`);
    this.recordDiagnostic('Library variant', 'success',
      `${node.name} -> ${variant?.name ?? variantId}`);
    return true;
  }

  // One shared offset for every copy, from the selection's combined
  // world bounds: the usual small offset, unless that would land
  // the copies' centre outside the active pane — then they are
  // shifted to the centre of the current view instead (depth /
  // height preserved; duplicate-placement.js). No pane description
  // (standalone/test use) keeps the default offset.
  duplicateOffsetFor(ids) {
    const bounds = unionBounds(
      ids.map((id) => nodeBoundsWorld(this.scene, id)),
    );
    let info = null;
    try {
      info = this.activePaneInfo?.() ?? null;
    } catch {
      info = null;
    }
    return duplicatePlacement(bounds, info);
  }

  duplicateSelected() {
    const ids = this.selectedRootIds();
    if (!ids.length) return;
    const { offset, recentered } = this.duplicateOffsetFor(ids);
    const copies = this.mutate((scene) => ids.map(
      (id) => duplicateNode(scene, id, offset),
    ).filter(Boolean));
    this.selectNodes(copies);
    this.setStatus((copies.length === 1
      ? `Duplicated to ${this.scene.nodes[copies[0]].name}`
      : `Duplicated ${copies.length} items`)
      + (recentered ? ' (placed in current view)' : ''));
  }

  // Duplicate Linked (Alt+D): instances sharing mesh/materials/
  // segments with the source — edit any, all follow. Transform,
  // name and visibility are the copy's own.
  duplicateLinkedSelected() {
    const ids = this.selectedRootIds();
    if (!ids.length) return;
    const { offset, recentered } = this.duplicateOffsetFor(ids);
    const copies = this.mutate((scene) => ids.map(
      (id) => duplicateLinkedNode(scene, id, offset),
    ).filter(Boolean));
    this.selectNodes(copies);
    this.setStatus((copies.length === 1
      ? `Linked instance ${this.scene.nodes[copies[0]].name} `
        + '(edits propagate to all instances)'
      : `Created ${copies.length} linked instances`)
      + (recentered ? ' (placed in current view)' : ''));
    this.recordDiagnostic('Duplicate linked', 'success',
      copies.map((id) => this.scene.nodes[id].name).join(', '));
  }

  // True when the selection holds an instance (group descendants
  // included) that Make Single User could break out.
  canMakeSingleUser() {
    return !this.selectionLibraryInstanceIds().length
      && (this.selectedObjectIds()
        .some((id) => isInstance(this.scene, id))
        || this.selection.nodes
          .some((id) => linkedRootOf(this.scene, id)));
  }

  makeSingleUserSelected() {
    if (!this.canMakeSingleUser()) {
      this.setStatus('Make Single User: selection has no instances');
      this.recordDiagnostic('Make single user', 'refused',
        'no instance in selection');
      return null;
    }
    const made = this.mutate((scene) => this.selection.nodes
      .flatMap((id) => makeSingleUser(scene, id)));
    const names = made.map((id) => this.scene.nodes[id].name);
    this.setStatus(`Made single user: ${names.join(', ')}`);
    this.recordDiagnostic('Make single user', 'success',
      `${names.join(', ')} now independent`);
    return made;
  }

  // Delete acts on what the mode selects: Object mode deletes
  // nodes; Edge mode dissolves the selected edge(s) (adjacent
  // faces merge, shared vertices retained); Face mode deletes the
  // selected face(s), leaving a hole; Vertex mode dissolves the
  // selected vertex/vertices when removal preserves the shape
  // (collinear, planar-interior, duplicate, unused) and refuses
  // real corners — it must never fall through to deleting the
  // whole object.
  deleteSelected() {
    if (this.mode === 'vertex') {
      return this.deleteSelectedVertices();
    }
    if (this.mode === 'edge' || this.mode === 'face') {
      return this.deleteSelectedElements();
    }
    return this.deleteSelectedNodes();
  }

  // Delete the selected nodes themselves, whatever the mode —
  // the outliner context menu's Delete (rows are nodes, so it
  // must not dissolve a face just because Face mode is active).
  deleteSelectedNodes() {
    if (!this.selection.nodes.length) return null;
    const ids = this.selectedRootIds();
    const names = ids.map((id) => this.scene.nodes[id]?.name ?? id);
    this.mutate((scene) => ids.forEach((id) => {
      if (scene.nodes[id]) deleteNode(scene, id);
    }));
    this.clearSelection();
    this.setStatus(`Deleted ${ids.length} item${ids.length > 1 ? 's' : ''}`);
    this.recordDiagnostic('Delete', 'success',
      `deleted ${names.join(', ')}`);
    return { deleted: ids.length };
  }

  // Vertex-mode Delete: dissolve the selected vertices when
  // removal preserves the shape (see dissolveVertices). Grouped
  // by unique shared mesh — marquee can span objects, and two
  // instances of one mesh name the same vertex indices, so they
  // dissolve once and propagate. One undo step; when every
  // vertex is refused, scene/history/selection stay untouched.
  deleteSelectedVertices() {
    const elements = this.selection.elements
      .filter((el) => el.kind === 'vertex');
    if (!elements.length) {
      this.setStatus('Select a vertex first, then Delete dissolves it');
      this.recordDiagnostic('Dissolve vertex', 'refused',
        'nothing selected');
      return null;
    }
    const byMesh = new Map();
    let refused = 0;
    for (const el of elements) {
      const node = this.scene.nodes[el.nodeId];
      if (node?.kind !== 'object') {
        refused += 1;
        continue;
      }
      const key = node.meshId ?? `node:${el.nodeId}`;
      if (!byMesh.has(key)) {
        byMesh.set(key, { nodeId: el.nodeId, indices: new Set(), owners: [] });
      }
      const group = byMesh.get(key);
      group.indices.add(el.index);
      if (!group.owners.includes(el.nodeId)) group.owners.push(el.nodeId);
    }
    const before = serializeScene(this.scene);
    let done = 0;
    const ownerIds = [];
    for (const group of byMesh.values()) {
      const node = this.scene.nodes[group.nodeId];
      const result = dissolveVertices(node.mesh, [...group.indices], {
        defaultMaterialId: node.materialId ?? null,
      });
      if (result.dissolved) node.mesh = result.mesh;
      done += result.dissolved;
      refused += result.refused;
      ownerIds.push(...group.owners);
    }
    const plural = (n) => `${n} vert${n === 1 ? 'ex' : 'ices'}`;
    if (!done) {
      this.setStatus(`Could not dissolve ${plural(refused)} `
        + '(removal would change the shape)');
      this.recordDiagnostic('Dissolve vertex', 'refused',
        `${plural(refused)} refused, scene untouched`);
      return { done, refused };
    }
    this.commitSnapshot(before);
    this.recordDiagnostic('Dissolve vertex', 'success',
      `${plural(done)} dissolved`
      + (refused ? `, ${plural(refused)} refused` : ''));
    this.selectNodes(ownerIds.filter((id) => this.scene.nodes[id]));
    this.setStatus(`Dissolved ${plural(done)}`
      + (refused ? ` (${plural(refused)} refused — `
        + 'removal would change the shape)' : ''));
    return { done, refused };
  }

  // Edge dissolve / face delete over the element set, grouped by
  // owning object (marquee can span objects). One undo step; when
  // every element is refused, scene and history stay untouched and
  // the selection is kept. On success the element selection clears
  // (indices shifted) but the owning object(s) stay selected.
  deleteSelectedElements() {
    const kind = this.mode; // 'edge' | 'face'
    const elements = this.selection.elements.filter((el) => el.kind === kind);
    if (!elements.length) {
      this.setStatus(kind === 'edge'
        ? 'Select an edge first, then Delete dissolves it'
        : 'Select a face first, then Delete removes it');
      this.recordDiagnostic(kind === 'edge' ? 'Dissolve edge' : 'Delete face',
        'refused', 'nothing selected');
      return null;
    }
    const byNode = new Map();
    for (const el of elements) {
      if (!byNode.has(el.nodeId)) byNode.set(el.nodeId, []);
      byNode.get(el.nodeId).push(el);
    }
    const before = serializeScene(this.scene);
    let done = 0;
    let refused = 0;
    for (const [nodeId, owned] of byNode) {
      const node = this.scene.nodes[nodeId];
      if (node?.kind !== 'object') {
        refused += owned.length;
        continue;
      }
      const result = kind === 'edge'
        ? dissolveEdges(node.mesh, owned.map((el) => [el.a, el.b]))
        : deleteFaces(node.mesh, owned.map((el) => el.index));
      const count = kind === 'edge' ? result.dissolved : result.deleted;
      if (count) node.mesh = result.mesh;
      done += count;
      refused += result.refused;
    }
    const noun = kind === 'edge' ? 'edge' : 'face';
    const plural = (n) => `${n} ${noun}${n === 1 ? '' : 's'}`;
    if (!done) {
      this.setStatus(kind === 'edge'
        ? `Could not dissolve ${plural(refused)} `
          + '(boundary, non-manifold, or invalid merge)'
        : `Could not delete ${plural(refused)}`);
      this.recordDiagnostic(kind === 'edge' ? 'Dissolve edge' : 'Delete face',
        'refused', `${plural(refused)} refused, scene untouched`);
      return { done, refused };
    }
    this.commitSnapshot(before);
    this.recordDiagnostic(kind === 'edge' ? 'Dissolve edge' : 'Delete face',
      'success', `${plural(done)} done`
        + (refused ? `, ${plural(refused)} refused` : ''));
    this.selectNodes([...byNode.keys()]
      .filter((id) => this.scene.nodes[id]));
    this.setStatus((kind === 'edge'
      ? `Dissolved ${plural(done)}`
      : `Deleted ${plural(done)}`)
      + (refused ? ` (${plural(refused)} refused)` : ''));
    return { done, refused };
  }

  groupSelected() {
    try {
      const id = this.mutate((scene) => groupNodes(scene, this.selection.nodes));
      this.selectNodes([id]);
      this.setStatus(`Grouped into ${this.scene.nodes[id].name}`);
      this.recordDiagnostic('Group', 'success',
        `${this.scene.nodes[id].children.length} item(s) into `
        + this.scene.nodes[id].name);
    } catch (error) {
      this.setStatus(error.message);
      this.recordDiagnostic('Group', 'refused', error.message);
    }
  }

  // Dissolve every selected group (outer + inner both go, leaving
  // the innermost children in place); selection lands on the
  // resulting children. One undo step.
  ungroupSelected() {
    if (this.selection.nodes.some(
      (id) => isLibraryInstance(this.scene, id),
    )) {
      this.setStatus('Ungroup refused — library items are '
        + 'transform-only; open the item JSON to edit it');
      this.recordDiagnostic('Ungroup', 'refused',
        'library item selected');
      return;
    }
    const groupIds = this.selection.nodes.filter(
      (id) => this.scene.nodes[id]?.kind === 'group',
    );
    if (!groupIds.length) {
      this.setStatus('Select a group to ungroup');
      this.recordDiagnostic('Ungroup', 'refused', 'no group selected');
      return;
    }
    const names = groupIds.map((id) => this.scene.nodes[id].name);
    const children = this.mutate((scene) => {
      // Start from the selection so non-group selections survive;
      // each dissolved group is replaced by its children in place.
      let result = [...this.selection.nodes];
      for (const groupId of groupIds) {
        if (scene.nodes[groupId]?.kind !== 'group') continue;
        const dissolved = ungroupNode(scene, groupId);
        result = result.flatMap(
          (id) => (id === groupId ? dissolved : [id]),
        );
      }
      return result;
    });
    this.selectNodes(children);
    this.setStatus(groupIds.length === 1
      ? 'Ungrouped'
      : `Ungrouped ${groupIds.length} groups`);
    this.recordDiagnostic('Ungroup', 'success',
      `dissolved ${names.join(', ')}`);
  }

  // Objects a Merge & Weld would join (groups expanded,
  // reference planes skipped) — drives the button's enabled state.
  mergeableObjectCount() {
    if (this.selectionLibraryInstanceIds().length) return 0;
    return activeVertexObjectIds(this.scene, this.selection.nodes).length;
  }

  // Merge & Weld: join the selected objects into the first one
  // and weld coincident vertices, so back-to-back open shells
  // become one watertight object (internal coincident faces of
  // face-to-face solids cancel). One object selected welds in
  // place as cleanup. One undo step; selection lands on the
  // merged object.
  mergeAndWeldSelected() {
    if (this.mode !== 'object') {
      this.setStatus('Merge & Weld works in Object mode');
      this.recordDiagnostic('Merge & Weld', 'refused',
        `works in Object mode, not ${this.mode} mode`);
      return null;
    }
    if (!this.mergeableObjectCount()) {
      this.setStatus('Select an object first, then Merge & Weld');
      this.recordDiagnostic('Merge & Weld', 'refused', 'nothing selected');
      return null;
    }
    const before = serializeScene(this.scene);
    const result = mergeAndWeld(this.scene, this.selection.nodes);
    if (!result) return null;
    const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
    if (!result.changed) {
      this.setStatus(`No coincident vertices to weld in ${result.name}`);
      this.recordDiagnostic('Merge & Weld', 'info',
        `no coincident vertices to weld in ${result.name}`);
      return result;
    }
    this.recordDiagnostic('Merge & Weld', 'success',
      `merged ${result.mergedObjects} object(s) into ${result.name}, `
      + `welded ${result.weldedVertices} vertices, `
      + `removed ${result.removedFaces} faces`);
    this.commitSnapshot(before);
    this.selectNodes([result.id]);
    const notes = [];
    if (result.clearedMaskIds.length) notes.push('mask assignment cleared');
    if (result.retargetedMaskIds.length) {
      notes.push(`${plural(result.retargetedMaskIds.length, 'mask')} retargeted`);
    }
    if (result.clearedIntersectionIds?.length) {
      notes.push('Intersection assignment cleared');
    }
    if (result.retargetedIntersectionIds?.length) {
      notes.push(`${plural(result.retargetedIntersectionIds.length, 'Intersection')} retargeted`);
    }
    if (result.skippedIds.length) {
      notes.push(`${plural(result.skippedIds.length, 'reference plane')} skipped`);
    }
    if (result.madeSingleUser?.length) {
      notes.push(`made single user: ${result.madeSingleUser.join(', ')}`);
    }
    const weldedLabel = `welded ${result.weldedVertices} `
      + `vert${result.weldedVertices === 1 ? 'ex' : 'ices'}`;
    this.setStatus((result.mergedObjects > 1
      ? `Merged ${plural(result.mergedObjects, 'object')}, `
        + `${weldedLabel}, removed ${plural(result.removedFaces, 'face')}`
      : `Welded ${result.name}: ${weldedLabel}, `
        + `removed ${plural(result.removedFaces, 'face')}`)
      + (notes.length ? ` (${notes.join('; ')})` : ''));
    return result;
  }

  // Objects a Boolean Union would consume (groups expanded,
  // Ghost/Off included, reference planes skipped) — drives the
  // menu/inspector enabled state. One object counts: Union
  // self-cleans a joined object holding intersecting shells, and
  // explains itself when there is nothing to do.
  unionableObjectCount() {
    return unionObjectIds(this.scene, this.selection.nodes).length;
  }

  canUnionSelected() {
    return this.mode === 'object' && this.unionableObjectCount() > 0
      && !this.selectionLibraryInstanceIds().length;
  }

  // Boolean Union: selected objects/groups become one solid in
  // the first object — internal faces where solids overlap drop
  // out, intersection edges appear, disjoint solids stay as
  // separate shells of the result. A single joined object with
  // intersecting shells self-cleans the same way. Open /
  // non-manifold / self-intersecting-single-shell sources are
  // refused with the reason, scene untouched. One undo step;
  // selection lands on the result.
  unionSelected() {
    if (this.mode !== 'object') {
      this.setStatus('Boolean Union works in Object mode');
      this.recordDiagnostic('Boolean Union', 'refused',
        `works in Object mode, not ${this.mode} mode`);
      return null;
    }
    if (!this.unionableObjectCount()) {
      this.setStatus('Select at least one object or group first, then Union');
      this.recordDiagnostic('Boolean Union', 'refused', 'nothing selected');
      return null;
    }
    const before = serializeScene(this.scene);
    const snapshot = JSON.parse(JSON.stringify(this.scene));
    let result;
    try {
      result = unionObjects(this.scene, this.selection.nodes);
    } catch (error) {
      // Model computes before mutating, but never leave a
      // half-absorbed scene behind if something throws anyway.
      this.scene = syncSharedMeshes(snapshot);
      this.pruneSelection();
      this.emit('scene');
      this.emit('selection');
      this.setStatus(`Boolean Union failed: ${error.message} — scene untouched`);
      this.recordDiagnostic('Boolean Union', 'failed', error.message);
      return null;
    }
    const volume = (value) => formatVolume(value, this.unitSystem);
    if (!result.changed) {
      this.setStatus(result.reason);
      this.recordDiagnostic('Boolean Union',
        result.outcome === 'info' ? 'info' : result.outcome,
        result.reason);
      return result;
    }
    this.recordDiagnostic('Boolean Union', 'success',
      `unioned ${result.unionObjects} object(s) / ${result.shells} shell(s) `
      + `into ${result.name}; volume ${volume(result.volumeBefore)} `
      + `-> ${volume(result.volumeAfter)}`
      + (result.madeSingleUser.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : ''));
    this.commitSnapshot(before);
    this.selectNodes([result.id]);
    const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
    const notes = [];
    if (result.clearedMaskIds.length) notes.push('mask assignment cleared');
    if (result.retargetedMaskIds.length) {
      notes.push(`${plural(result.retargetedMaskIds.length, 'mask')} retargeted`);
    }
    if (result.clearedIntersectionIds?.length) {
      notes.push('Intersection assignment cleared');
    }
    if (result.retargetedIntersectionIds?.length) {
      notes.push(`${plural(result.retargetedIntersectionIds.length, 'Intersection')} retargeted`);
    }
    if (result.skippedIds.length) {
      notes.push(`${plural(result.skippedIds.length, 'reference plane')} skipped`);
    }
    if (result.madeSingleUser.length) {
      notes.push(`made single user: ${result.madeSingleUser.join(', ')}`);
    }
    this.setStatus((result.unionObjects > 1
      ? `Unioned ${plural(result.unionObjects, 'object')} into ${result.name}`
      : `Unioned ${plural(result.shells, 'shell')} in ${result.name}`)
      + ` (volume ${volume(result.volumeBefore)}`
      + ` → ${volume(result.volumeAfter)})`
      + (notes.length ? ` (${notes.join('; ')})` : ''));
    return result;
  }

  // Objects Cleanup would process (groups expanded, Ghost/Off
  // included, reference planes skipped) — drives the menu /
  // inspector enabled state.
  cleanableObjectCount() {
    return cleanupObjectIds(this.scene, this.selection.nodes).length;
  }

  canCleanupSelected() {
    return this.mode === 'object' && this.cleanableObjectCount() > 0
      && !this.selectionLibraryInstanceIds().length;
  }

  // Cleanup: shape-preserving topology cleanup of the selected
  // objects/groups — collinear degree-2 and interior planar
  // vertices dissolved, coplanar same-material seams dissolved,
  // duplicate/unused vertices removed. Instances clean once per
  // shared mesh and propagate; parametric Plane/Circle grids are
  // skipped. One undo step; a no-op/refusal adds no history.
  cleanupSelected() {
    if (this.mode !== 'object') {
      this.setStatus('Cleanup works in Object mode');
      this.recordDiagnostic('Cleanup', 'refused',
        `works in Object mode, not ${this.mode} mode`);
      return null;
    }
    if (!this.cleanableObjectCount()) {
      this.setStatus('Select at least one object or group first, then Cleanup');
      this.recordDiagnostic('Cleanup', 'refused', 'nothing selected');
      return null;
    }
    const before = serializeScene(this.scene);
    const snapshot = JSON.parse(JSON.stringify(this.scene));
    let result;
    try {
      result = cleanupObjects(this.scene, this.selection.nodes);
    } catch (error) {
      this.scene = syncSharedMeshes(snapshot);
      this.pruneSelection();
      this.emit('scene');
      this.emit('selection');
      this.setStatus(`Cleanup failed: ${error.message} — scene untouched`);
      this.recordDiagnostic('Cleanup', 'failed', error.message);
      return null;
    }
    if (!result.changed) {
      this.setStatus(result.reason);
      this.recordDiagnostic('Cleanup',
        result.outcome === 'info' ? 'info' : result.outcome,
        result.reason
        + (result.refusals.some(({ detail }) => detail)
          ? ` ${result.refusals.map(({ detail }) => detail)
            .filter(Boolean).join(' ')}` : ''));
      return result;
    }
    const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;
    const breakdown = [
      ['collinear', result.collinearVertices],
      ['planar', result.planarVertices],
      ['duplicate', result.duplicateVertices],
      ['unused/orphaned', result.unusedVertices],
    ].filter(([, count]) => count > 0)
      .map(([label, count]) => `${count} ${label}`)
      .join(', ');
    const counts = [
      result.removedVertices
        ? `removed ${result.removedVertices} `
          + `vert${result.removedVertices === 1 ? 'ex' : 'ices'}`
          + (breakdown ? ` (${breakdown})` : '')
        : null,
      result.dissolvedSeams
        ? `dissolved ${plural(result.dissolvedSeams, 'coplanar seam')}`
        : null,
      result.removedFaces
        ? `removed ${plural(result.removedFaces, 'face')}` : null,
    ].filter(Boolean).join(', ');
    const notes = [];
    if (result.skippedParametricNames.length) {
      notes.push(`parametric skipped: `
        + result.skippedParametricNames.join(', '));
    }
    if (result.skippedIds.length) {
      notes.push(`${plural(result.skippedIds.length, 'reference plane')} skipped`);
    }
    if (result.refusals.length) {
      notes.push(`refused: ${result.refusals
        .map(({ name, reason }) => `${name} (${reason})`).join('; ')}`);
    }
    this.recordDiagnostic('Cleanup', 'success',
      `cleaned ${result.changedNames.join(', ')}: ${counts}`
      + (notes.length ? `; ${notes.join('; ')}` : ''));
    this.commitSnapshot(before);
    this.selectNodes(this.selection.nodes
      .filter((id) => this.scene.nodes[id]));
    const target = result.changedNames.length === 1
      ? result.changedNames[0]
      : plural(result.changedNames.length, 'object');
    this.setStatus(`Cleaned ${target}: ${counts}`
      + (notes.length ? ` (${notes.join('; ')})` : ''));
    return result;
  }

  // --- Apply Transforms + normals ---------------------------------------------
  // Model menu: Apply Rotation / Position / All bake the selected
  // nodes' (and descendants') local transform into geometry /
  // children / reference quads, resetting the baked component(s)
  // with the world appearance identical. Scale needs no item: it
  // is already baked by the inspector/gizmo. A selection with
  // nothing to bake is a no-op with no undo step.
  applyTransformsSelected(mode) {
    const labels = {
      rotation: 'Apply Rotation',
      position: 'Apply Position',
      all: 'Apply All',
    };
    const label = labels[mode];
    if (!label) return null;
    if (this.refuseLibraryEdit(label)) return null;
    if (!this.selection.nodes.length) {
      this.setStatus(`Select an object or group first, then ${label}`);
      this.recordDiagnostic(label, 'refused', 'nothing selected');
      return null;
    }
    if (!applyTransformsWouldChange(this.scene, this.selection.nodes, mode)) {
      this.setStatus(`${label}: nothing to bake — already zero`);
      this.recordDiagnostic(label, 'info',
        'selection already has zero '
        + (mode === 'all' ? 'position and rotation' : mode));
      return { nodes: 0, objects: 0, groups: 0, references: 0, vertices: 0 };
    }
    const result = this.mutate(
      (scene) => applyTransforms(scene, this.selection.nodes, mode),
    );
    const parts = [
      result.objects && `${result.objects} object(s)`,
      result.groups && `${result.groups} group(s)`,
      result.references && `${result.references} reference plane(s)`,
    ].filter(Boolean);
    this.setStatus(
      `Applied ${mode === 'all' ? 'rotation + position' : mode} to `
      + `${parts.join(', ')} — world appearance unchanged`
      + (mode === 'all' ? ' (scale is already baked)' : '')
      + (result.madeSingleUser?.length
        ? `; made single user: ${result.madeSingleUser.join(', ')}` : ''),
    );
    this.recordDiagnostic(label, 'success',
      `baked ${mode} into ${parts.join(', ')}; `
      + `${result.vertices} vertices rewritten; world unchanged`);
    return result;
  }

  // Object ids in the selection, groups expanded (visibility is
  // display state — a Ghost/Off object selected in the outliner
  // still flips/recalculates).
  selectedObjectIds() {
    const ids = [];
    for (const id of this.selection.nodes) {
      for (const candidate of [id, ...descendantsOf(this.scene, id)]) {
        if (this.scene.nodes[candidate]?.kind === 'object'
          && !isLibraryInternal(this.scene, candidate)
          && !ids.includes(candidate)) ids.push(candidate);
      }
    }
    return ids;
  }

  canFlipFaces() {
    const faceElements = this.selection.elements
      .filter((el) => el.kind === 'face');
    if (this.selection.elements.length) return faceElements.length > 0;
    return this.selectedObjectIds()
      .some((id) => this.scene.nodes[id].mesh?.faces?.length);
  }

  canRecalculateOutside() {
    return this.selectedObjectIds()
      .some((id) => this.scene.nodes[id].mesh?.faces?.length);
  }

  // Flip Faces (Shift+N): reverse winding of the selected
  // face(s), or of every face of the selected objects/groups.
  // One undo step.
  flipFacesSelected() {
    const faceElements = this.selection.elements
      .filter((el) => el.kind === 'face');
    if (this.selection.elements.length && !faceElements.length) {
      this.setStatus('Flip Faces needs faces or objects selected');
      this.recordDiagnostic('Flip faces', 'refused',
        `${this.mode} elements selected, no faces`);
      return null;
    }
    const targets = faceElements.length
      ? faceElements.map((el) => ({ nodeId: el.nodeId, faceIndices: [el.index] }))
      : this.selectedObjectIds()
        .map((nodeId) => ({ nodeId, faceIndices: null }));
    if (!targets.length) {
      this.setStatus('Select faces or an object first, then Flip Faces');
      this.recordDiagnostic('Flip faces', 'refused', 'nothing selected');
      return null;
    }
    const result = this.mutate((scene) => flipSceneFaces(scene, targets));
    if (!result.faces) {
      this.setStatus('Flip Faces: no faces to flip');
      this.recordDiagnostic('Flip faces', 'info', 'no usable faces');
      return result;
    }
    this.setStatus(
      `Flipped ${result.faces} face(s) on ${result.objects} object(s)`,
    );
    this.recordDiagnostic('Flip faces', 'success',
      `${result.faces} face(s) on ${result.objects} object(s) reversed`);
    return result;
  }

  // Recalculate Outside (N): consistent winding per connected
  // component, oriented outward (signed volume when closed;
  // open components are best-effort and reported). Already
  // outward is a no-op with no undo step.
  recalculateOutsideSelected() {
    const faceElements = this.selection.elements
      .filter((el) => el.kind === 'face');
    const ids = faceElements.length
      ? [...new Set(faceElements.map((el) => el.nodeId))]
      : this.selection.nodes;
    const plan = recalculateSceneOutside(this.scene, ids, { dryRun: true });
    if (!plan.objects) {
      this.setStatus('Select an object first, then Recalculate Outside');
      this.recordDiagnostic('Recalculate outside', 'refused',
        'no object selected');
      return null;
    }
    const notes = [
      plan.openComponents
        && `${plan.openComponents} open component(s), best effort`,
      plan.ambiguous && `${plan.ambiguous} ambiguous (flat/open)`,
      plan.conflicts && `${plan.conflicts} non-manifold conflict(s)`,
    ].filter(Boolean);
    if (!plan.facesFlipped) {
      this.setStatus('Normals already point outside'
        + (notes.length ? ` (${notes.join('; ')})` : ''));
      this.recordDiagnostic('Recalculate outside', 'info',
        `already outward on ${plan.objects} object(s)`
        + (notes.length ? `; ${notes.join('; ')}` : ''));
      return plan;
    }
    const result = this.mutate(
      (scene) => recalculateSceneOutside(scene, ids),
    );
    this.setStatus(
      `Recalculated outside: flipped ${result.facesFlipped} face(s) `
      + `on ${result.objects} object(s)`
      + (notes.length ? ` (${notes.join('; ')})` : ''),
    );
    this.recordDiagnostic('Recalculate outside', 'success',
      `flipped ${result.facesFlipped} of ${result.faces} face(s) on `
      + `${result.objects} object(s), ${result.components} component(s)`
      + (notes.length ? `; ${notes.join('; ')}` : ''));
    return result;
  }

  splitSelectedFace() {
    const face = this.selection.face;
    if (!face) {
      this.setStatus(this.selection.elements.length > 1
        ? 'Split works on a single face — select just one'
        : 'Select a face first (Face mode), then Split');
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

  // Create Face / Fill (Shift+F, Model menu): a surface between
  // the selected vertices (Vertex mode, any order) or the
  // selected edges forming a closed loop (Edge mode). Winding is
  // auto-oriented by the model operation; the new face becomes
  // the selection. One undo step; refusals leave scene, history
  // and selection untouched and say why in status + diagnostics.
  createFaceFromSelection() {
    const refuse = (reason) => {
      this.setStatus(`Create Face: ${reason}`);
      this.recordDiagnostic('Create face', 'refused', reason);
      return null;
    };
    if (this.mode !== 'vertex' && this.mode !== 'edge') {
      return refuse('works in Vertex or Edge mode');
    }
    const kind = this.mode;
    const elements = this.selection.elements.filter((el) => el.kind === kind);
    if (elements.length < 3) {
      return refuse(kind === 'vertex'
        ? 'select at least 3 vertices'
        : 'select at least 3 edges forming a closed loop');
    }
    const nodeIds = [...new Set(elements.map((el) => el.nodeId))];
    if (nodeIds.length > 1) {
      return refuse('selection spans multiple objects — merge them first');
    }
    const [nodeId] = nodeIds;
    const node = this.scene.nodes[nodeId];
    if (node?.kind !== 'object') return refuse('selection is not an object');
    const worldCamera = this.activeCameraDirection?.() ?? null;
    const cameraDirection = worldCamera
      ? transformDirection(invert(worldMatrix(this.scene, nodeId)), worldCamera)
      : null;
    const result = createFace(node.mesh, {
      vertexIndices: kind === 'vertex'
        ? elements.map((el) => el.index) : null,
      edges: kind === 'edge'
        ? elements.map((el) => [el.a, el.b]) : null,
      cameraDirection,
    });
    if (result.error) return refuse(result.error);
    const before = serializeScene(this.scene);
    node.mesh = result.mesh;
    this.commitSnapshot(before);
    this.selectElements([{
      kind: 'face', nodeId, index: result.faceIndex,
    }]);
    const notes = [];
    if (result.nonPlanar) notes.push('non-planar loop');
    if (result.sharedEdges) {
      notes.push(`oriented by ${result.sharedEdges} shared edge`
        + `${result.sharedEdges === 1 ? '' : 's'}`);
    }
    this.setStatus(`Created a ${result.ring.length}-sided face on ${node.name}`
      + (notes.length ? ` (${notes.join('; ')})` : ''));
    this.recordDiagnostic('Create face', 'success',
      `${result.ring.length}-sided face on ${node.name} from `
      + `${elements.length} selected ${kind}s`
      + (notes.length ? `; ${notes.join('; ')}` : ''));
    return result;
  }

  // Join Faces is offered whenever 2+ faces are selected in
  // Face mode; the action itself refuses with the specific
  // reason (different objects, non-adjacent, non-coplanar, …).
  canJoinFacesSelected() {
    return this.mode === 'face'
      && this.selection.elements
        .filter((el) => el.kind === 'face').length >= 2;
  }

  // Join Faces (J, Edit/Model menu, tool options): merge the
  // selected adjacent coplanar faces of one object into one
  // n-gon — shared edges dissolved, collinear outline vertices
  // removed where no other face needs them. Differing materials
  // keep the first selected face's, reported in status +
  // diagnostics. Instances propagate via commitSnapshot. One
  // undo step; selection lands on the joined face; refusals
  // leave scene, history and selection untouched.
  joinSelectedFaces() {
    const refuse = (reason) => {
      this.setStatus(`Join Faces: ${reason}`);
      this.recordDiagnostic('Join faces', 'refused', reason);
      return null;
    };
    if (this.mode !== 'face') return refuse('works in Face mode');
    const faces = this.selection.elements.filter((el) => el.kind === 'face');
    if (faces.length < 2) {
      return refuse('select at least 2 adjacent coplanar faces');
    }
    const nodeIds = [...new Set(faces.map((el) => el.nodeId))];
    if (nodeIds.length > 1) {
      return refuse('selected faces are on different objects — '
        + 'join faces of one object');
    }
    const [nodeId] = nodeIds;
    const node = this.scene.nodes[nodeId];
    if (node?.kind !== 'object') return refuse('selection is not an object');
    const result = joinFaces(node.mesh, faces.map((el) => el.index), {
      defaultMaterialId: node.materialId ?? null,
    });
    if (result.error) return refuse(result.error);
    const materialName = (id) => (id
      ? this.scene.materials[id]?.name ?? id
      : 'object default');
    const notes = [];
    if (result.dissolvedEdges) {
      notes.push(`dissolved ${result.dissolvedEdges} shared `
        + `edge${result.dissolvedEdges === 1 ? '' : 's'}`);
    }
    if (result.removedVertices) {
      notes.push(`removed ${result.removedVertices} `
        + `vert${result.removedVertices === 1 ? 'ex' : 'ices'}`);
    }
    if (result.materialsDiffer) {
      notes.push('kept first face material '
        + `(${materialName(result.materialId)})`);
    }
    const before = serializeScene(this.scene);
    node.mesh = result.mesh;
    this.commitSnapshot(before);
    this.selectElements([{
      kind: 'face', nodeId, index: result.joinedFaceIndex,
    }]);
    this.setStatus(`Joined ${result.joinedFaces} faces of ${node.name} `
      + `into one ${result.ring.length}-sided face`
      + (notes.length ? ` (${notes.join('; ')})` : ''));
    this.recordDiagnostic('Join faces', 'success',
      `${result.joinedFaces} faces of ${node.name} joined into a `
      + `${result.ring.length}-sided face`
      + (notes.length ? `; ${notes.join('; ')}` : '')
      + (result.materialsDiffer
        ? `; discarded ${result.discardedMaterialIds
          .map(materialName).join(', ')}` : ''));
    return result;
  }

  extrudeSelectedFace() {
    const faces = this.selection.elements.filter((el) => el.kind === 'face');
    if (!faces.length) {
      this.setStatus('Select a face first (Face mode), then Extrude');
      this.recordDiagnostic('Extrude', 'refused', 'no face selected');
      return;
    }
    const targets = this.faceTargets(faces);
    try {
      const caps = this.mutate((scene) => {
        const selected = [];
        for (const { nodeId, indices } of targets) {
          const result = extrudeFaces(
            scene.nodes[nodeId].mesh, indices, this.extrudeDistance,
          );
          scene.nodes[nodeId].mesh = result.mesh;
          selected.push(...result.capFaceIndices.map(
            (index) => ({ kind: 'face', nodeId, index }),
          ));
        }
        return selected;
      });
      this.selectElements(caps);
      this.setStatus(
        `Extruded ${faces.length} face${faces.length === 1 ? '' : 's'} `
        + `${this.lengthText(this.extrudeDistance)} along the face normal`,
      );
      this.recordDiagnostic('Extrude', 'success',
        `${faces.length} face(s) by ${this.lengthText(this.extrudeDistance)}`);
    } catch (error) {
      this.setStatus(error.message);
      this.recordDiagnostic('Extrude', 'failed', error.message);
    }
  }

  // Selected faces grouped by owning object.
  faceTargets(faces = this.selection.elements.filter(
    (el) => el.kind === 'face',
  )) {
    const byNode = new Map();
    for (const el of faces) {
      if (!byNode.has(el.nodeId)) byNode.set(el.nodeId, []);
      byNode.get(el.nodeId).push(el.index);
    }
    return [...byNode.entries()].map(([nodeId, indices]) => ({
      nodeId, indices,
    }));
  }

  // Selected faces with world centroid/normal/ring, or null when
  // the selection isn't purely faces on live object meshes (or a
  // face is degenerate). Shared by arrow placement and drag setup
  // so what is drawn is exactly what will move.
  selectedFacesForArrow() {
    const faces = this.selection.elements.filter((el) => el.kind === 'face');
    if (!faces.length || faces.length !== this.selection.elements.length) {
      return null;
    }
    const result = [];
    for (const el of faces) {
      const node = this.scene.nodes[el.nodeId];
      const ring = node?.kind === 'object' ? node.mesh.faces[el.index] : null;
      // Ghost/Off faces pass viewport clicks through; no arrow.
      // Isolation overrides display: isolated faces show On (and
      // get the arrow), non-isolated faces have vanished.
      const displayOn = this.isolation
        ? this.isNodeIsolatedVisible(el.nodeId)
        : effectiveVisibility(this.scene, el.nodeId) === 'on';
      if (!ring?.length || !displayOn) return null;
      const matrix = worldMatrix(this.scene, el.nodeId);
      const dir = transformDirection(matrix, faceNormal(node.mesh, el.index));
      const length = Math.hypot(...dir);
      if (!(length > 1e-9)) return null;
      result.push({
        nodeId: el.nodeId,
        index: el.index,
        ring: [...ring],
        centroid: transformPoint(matrix, faceCenter(node.mesh, el.index)),
        normal: dir.map((c) => c / length),
      });
    }
    return result;
  }

  // Face-arrow placement: average world centroid + average world
  // normal of the selected faces, or null when the arrow shouldn't
  // show (not Face mode, no pure face selection, another tool
  // armed, or normals cancelling out). During a drag the arrow
  // rides the moving faces: centroid + normal * distance. The
  // normal is always a plain [x, y, z] array for the drag math.
  faceArrowInfo() {
    if (this.mode !== 'face' || this.cleaveArmed || this.insetArmed
      || this.gizmoMode) return null;
    if (this.faceArrowDrag) {
      const { centroid, normal, distance } = this.faceArrowDrag;
      return {
        centroid: centroid.map((c, axis) => c + normal[axis] * distance),
        normal: [...normal],
        distance,
      };
    }
    const faces = this.selectedFacesForArrow();
    if (!faces) return null;
    const centroid = [0, 0, 0];
    const normal = [0, 0, 0];
    for (const face of faces) {
      for (let axis = 0; axis < 3; axis += 1) {
        centroid[axis] += face.centroid[axis] / faces.length;
        normal[axis] += face.normal[axis] / faces.length;
      }
    }
    const length = Math.hypot(...normal);
    if (!(length > 1e-6)) return null;
    return {
      centroid,
      normal: normal.map((c) => c / length),
      distance: 0,
    };
  }

  // Begin a face-arrow drag: snapshot for preview rebuilds and
  // Escape-cancel. The drag translates the selected faces'
  // vertices along their normal(s) — shared vertices move once,
  // along the normalized average of the selected faces meeting
  // there (bisector for adjacent faces), so adjacent unselected
  // faces stretch and no topology is created. This is also what
  // happens on an extrusion cap: the cap face simply moves.
  // Extrude (X / button / inspector distance) remains the only
  // topology-creating push/pull.
  beginFaceArrowDrag() {
    const info = this.faceArrowInfo();
    const faces = info ? this.selectedFacesForArrow() : null;
    if (!info || !faces || this.faceArrowDrag) return null;
    const byVertex = new Map();
    for (const face of faces) {
      for (const index of face.ring) {
        const key = `${face.nodeId}:${index}`;
        const entry = byVertex.get(key) ?? {
          nodeId: face.nodeId, index, normalSum: [0, 0, 0],
        };
        for (let axis = 0; axis < 3; axis += 1) {
          entry.normalSum[axis] += face.normal[axis];
        }
        byVertex.set(key, entry);
      }
    }
    // Group vertices by (node, direction) so preview moves are a
    // handful of moveTargetsWorld calls, not one per vertex.
    const groups = new Map();
    for (const { nodeId, index, normalSum } of byVertex.values()) {
      const length = Math.hypot(...normalSum);
      const normal = length > 1e-9
        ? normalSum.map((c) => c / length)
        : [...info.normal];
      const key = `${nodeId}|${normal.map((c) => c.toFixed(12)).join(',')}`;
      const group = groups.get(key) ?? { nodeId, indices: [], normal };
      group.indices.push(index);
      groups.set(key, group);
    }
    this.faceArrowDrag = {
      mode: 'translate-face',
      faces: faces.map(({ nodeId, index }) => ({ nodeId, index })),
      vertexMoves: [...groups.values()],
      centroid: info.centroid,
      normal: info.normal,
      distance: 0,
      snapshot: syncSharedMeshes(JSON.parse(JSON.stringify(this.scene))),
      selection: JSON.parse(JSON.stringify(this.selection)),
    };
    this.emit('face-arrow');
    return this.faceArrowDrag;
  }

  // Live preview at a drag distance (negative moves against the
  // normal). Rebuilt from the snapshot each time, so dragging back
  // through zero never accumulates geometry.
  setFaceArrowDragDistance(distance) {
    const drag = this.faceArrowDrag;
    if (!drag || !Number.isFinite(distance)) return false;
    const scene = syncSharedMeshes(JSON.parse(JSON.stringify(drag.snapshot)));
    if (distance !== 0) {
      for (const move of drag.vertexMoves) {
        const delta = move.normal.map((c) => c * distance);
        if (!moveTargetsWorld(scene, [{
          nodeId: move.nodeId, indices: move.indices,
        }], delta)) return false;
      }
    }
    drag.distance = distance;
    this.applyingFaceArrowPreview = true;
    this.scene = scene;
    this.selection = JSON.parse(JSON.stringify(drag.selection));
    this.emit('scene');
    this.emit('face-arrow');
    this.applyingFaceArrowPreview = false;
    this.setStatus(
      `Move face${drag.faces.length === 1 ? '' : 's'} `
      + `${this.lengthText(distance, { signed: true })} `
      + 'along the normal — release commits, Escape cancels',
    );
    return true;
  }

  commitFaceArrowDrag() {
    const drag = this.faceArrowDrag;
    if (!drag) return null;
    const { distance, snapshot } = drag;
    this.faceArrowDrag = null;
    this.emit('face-arrow');
    if (!distance) {
      this.scene = snapshot;
      this.selection = drag.selection;
      this.emit('scene');
      this.emit('selection');
      return null;
    }
    this.undoStack.push(serializeScene(snapshot));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
    const count = drag.faces.length;
    this.setStatus(
      `Moved ${count} face${count === 1 ? '' : 's'} `
      + `${this.lengthText(distance, { signed: true })} along the normal`,
    );
    this.recordDiagnostic('Face arrow', 'success',
      `translated ${count} face(s) by ${this.lengthText(distance)} `
      + 'along the normal (no new topology)');
    return { distance, faces: count, mode: drag.mode };
  }

  cancelFaceArrowDrag() {
    const drag = this.faceArrowDrag;
    if (!drag) return false;
    this.faceArrowDrag = null;
    this.scene = drag.snapshot;
    this.selection = drag.selection;
    this.emit('scene');
    this.emit('selection');
    this.emit('face-arrow');
    return true;
  }

  setInsetDistance(distance) {
    if (!Number.isFinite(distance) || distance <= 0) return;
    this.insetDistance = distance;
    if (this.insetArmed) this.setInsetAmount(distance);
    else this.emit('grid'); // options bar re-renders its inputs
  }

  // Selected faces grouped by owning object, or null + status
  // when inset can't run (wrong mode / no face selected).
  insetTargets() {
    if (this.mode !== 'face') {
      this.setStatus('Inset works in Face mode');
      return null;
    }
    const faces = this.selection.elements.filter((el) => el.kind === 'face');
    if (!faces.length) {
      this.setStatus('Select a face first (Face mode), then Inset (I)');
      return null;
    }
    return this.faceTargets(faces);
  }

  // Arm interactive inset: preview at the current distance,
  // mouse drag adjusts the amount, click/Enter commits, Escape
  // cancels. Multi-face selections inset each face individually.
  armInset() {
    if (this.insetArmed) return true;
    const targets = this.insetTargets();
    if (!targets) return false;
    let maxAmount = Infinity;
    for (const { nodeId, indices } of targets) {
      const node = this.scene.nodes[nodeId];
      if (node?.kind !== 'object') {
        this.setStatus('Inset needs an object face');
        return false;
      }
      for (const index of indices) {
        maxAmount = Math.min(maxAmount, maxInsetAmount(node.mesh, index));
      }
    }
    if (!(maxAmount > 0)) {
      this.setStatus('Inset refused — face is non-planar or degenerate');
      this.recordDiagnostic('Inset', 'refused',
        'face is non-planar or degenerate');
      return false;
    }
    this.disarmCleave();
    this.cancelFaceArrowDrag();
    if (this.gizmoMode) {
      this.gizmoMode = null;
      this.emit('gizmo');
    }
    this.insetArmed = {
      targets,
      amount: 0,
      maxAmount,
      snapshot: syncSharedMeshes(JSON.parse(JSON.stringify(this.scene))),
      selection: JSON.parse(JSON.stringify(this.selection)),
    };
    const amount = Math.min(this.insetDistance, maxAmount * 0.999);
    this.setInsetAmount(amount);
    if (this.insetDistance >= maxAmount) {
      this.setStatus(
        `Inset clamped to ${this.lengthText(amount)} — face would collapse`,
      );
    }
    return true;
  }

  // Update the preview amount (clamped below collapse). The
  // preview is rebuilt from the arm-time snapshot each time, so
  // dragging never accumulates geometry.
  setInsetAmount(amount) {
    const armed = this.insetArmed;
    if (!armed || !Number.isFinite(amount)) return false;
    const clamped = Math.min(Math.max(amount, 0), armed.maxAmount * 0.999);
    const scene = syncSharedMeshes(JSON.parse(JSON.stringify(armed.snapshot)));
    const inner = [];
    if (clamped > 0) {
      for (const { nodeId, indices } of armed.targets) {
        const result = insetFaces(scene.nodes[nodeId].mesh, indices, clamped);
        if (!result) return false;
        scene.nodes[nodeId].mesh = result.mesh;
        inner.push(...result.innerFaceIndices.map(
          (index) => ({ kind: 'face', nodeId, index }),
        ));
      }
    }
    if (inner.length) syncSharedMeshes(scene, null, armed.targets[0].nodeId);
    armed.amount = clamped;
    this.insetDistance = clamped || this.insetDistance;
    this.applyingInsetPreview = true;
    this.scene = scene;
    if (inner.length) this.selectElements(inner);
    this.emit('scene');
    this.emit('inset');
    this.applyingInsetPreview = false;
    this.setStatus(
      `Inset ${this.lengthText(clamped)} — drag to adjust, click/Enter commits`,
    );
    return true;
  }

  commitInset() {
    const armed = this.insetArmed;
    if (!armed) return null;
    const { amount, snapshot } = armed;
    this.insetArmed = null;
    this.emit('inset');
    if (!(amount > 0)) {
      this.scene = snapshot;
      this.selection = armed.selection;
      this.emit('scene');
      this.emit('selection');
      this.setStatus('Inset cancelled');
      return null;
    }
    // One undo step: the arm-time snapshot, serialized like every
    // other history entry. Preview scene/selection stay as-is —
    // inner faces remain selected, ready to extrude.
    this.undoStack.push(serializeScene(snapshot));
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
    const count = armed.targets.reduce(
      (sum, target) => sum + target.indices.length, 0,
    );
    this.setStatus(
      `Inset ${count} face${count === 1 ? '' : 's'} by ${this.lengthText(amount)}`,
    );
    this.recordDiagnostic('Inset', 'success',
      `${count} face(s) by ${this.lengthText(amount)}`);
    return { amount, faces: count };
  }

  cancelInset() {
    const armed = this.insetArmed;
    if (!armed) return false;
    this.insetArmed = null;
    this.scene = armed.snapshot;
    this.selection = armed.selection;
    this.emit('scene');
    this.emit('selection');
    this.emit('inset');
    return true;
  }

  // Immediate inset at an exact amount (tests / programmatic):
  // arm + set + commit as one undo step.
  insetSelectedFaces(amount = this.insetDistance) {
    if (!this.armInset()) return null;
    if (amount >= this.insetArmed.maxAmount) {
      const clamped = this.insetArmed.maxAmount * 0.999;
      this.setInsetAmount(clamped);
      const result = this.commitInset();
      this.setStatus(
        `Inset clamped to ${this.lengthText(clamped)} — face would collapse`,
      );
      return result;
    }
    this.setInsetAmount(amount);
    return this.commitInset();
  }

  // --- cleave -------------------------------------------------------------------
  // C arms cleave. Face mode is two-point: a ghost vertex rides
  // the nearest visible edge of the selected face; click places
  // it, click a point on another edge and the face splits between
  // the two (controller draws ghost + dotted line). Object mode
  // keeps JED's sector cleave: drag a line in an ortho pane, the
  // selected object(s) cut into two objects each along its plane.
  // Vertex/Edge modes refuse with a hint. A face must be selected
  // before arming — the ghost needs a face to ride.
  armCleave() {
    if (this.mode === 'vertex' || this.mode === 'edge') {
      this.setStatus('Cleave works in Face or Object mode');
      return false;
    }
    if (this.mode === 'face' && !this.selection.face) {
      this.setStatus(this.selection.elements.length > 1
        ? 'Cleave works on a single face — select just one'
        : 'Select a face first, then Cleave (C)');
      return false;
    }
    if (this.mode === 'object' && this.refuseLibraryEdit('Cleave')) {
      return false;
    }
    if (this.mode === 'object'
      && !cleavableObjectIds(this.scene, this.selection.nodes).length) {
      this.setStatus('Select an object first, then Cleave (C)');
      return false;
    }
    this.cancelInset();
    if (this.gizmoMode) {
      this.gizmoMode = null;
      this.emit('gizmo');
    }
    this.cleaveArmed = true;
    this.cleaveFaceTarget = this.mode === 'face'
      ? { ...this.selection.face } : null;
    this.cleavePoint = null;
    this.cleaveGhost = null;
    this.cleaveObjectDrag = null;
    this.cleaveObjectPreview = null;
    this.emit('cleave');
    this.setStatus(this.mode === 'face'
      ? 'Cleave: click a point on a face edge'
      : 'Cleave: drag a line across the selection');
    return true;
  }

  disarmCleave() {
    if (!this.cleaveArmed) return;
    this.cleaveArmed = false;
    this.cleaveFaceTarget = null;
    this.cleavePoint = null;
    this.cleaveGhost = null;
    this.cleaveObjectDrag = null;
    this.cleaveObjectPreview = null;
    this.emit('cleave');
  }

  toggleCleave() {
    if (this.cleaveArmed) {
      this.disarmCleave();
      this.setStatus('Cleave cancelled');
    } else this.armCleave();
  }

  // Publish the hovered pane's ghost point so all panes render
  // it. Transient UI state: no history, no autosave; identical
  // republishes don't re-emit (pointermove streams).
  setCleaveGhost(ghost) {
    const next = ghost
      ? {
        a: ghost.a,
        b: ghost.b,
        t: ghost.t,
        snap: ghost.snap ? { ...ghost.snap } : null,
      }
      : null;
    const prev = this.cleaveGhost;
    const same = prev === next || (prev && next
      && prev.a === next.a && prev.b === next.b
      && Math.abs(prev.t - next.t) < 1e-12
      && prev.snap?.kind === next.snap?.kind
      && prev.snap?.axis === next.snap?.axis
      && prev.snap?.vertexIndex === next.snap?.vertexIndex);
    if (same) return;
    this.cleaveGhost = next;
    this.emit('cleave-ghost');
  }

  // Publish the object-cleave hover endpoint / drag line so all
  // panes draw the dots. Transient UI state like the face ghost:
  // no history, no autosave, identical republishes don't re-emit.
  setCleaveObjectPreview(endpoint) {
    const next = endpoint ? structuredClone(endpoint) : null;
    if (JSON.stringify(next) === JSON.stringify(this.cleaveObjectPreview)) {
      return;
    }
    this.cleaveObjectPreview = next;
    this.emit('cleave-object');
  }

  setCleaveObjectDrag(drag) {
    const next = drag ? structuredClone(drag) : null;
    if (JSON.stringify(next) === JSON.stringify(this.cleaveObjectDrag)) return;
    this.cleaveObjectDrag = next;
    this.emit('cleave-object');
  }

  // One click of the two-point face cleave. `point` is an edge
  // descriptor { a, b, t } on the armed face (controller ghost).
  // First click places the vertex marker; second splits the face
  // between the points as ONE undo step — undo removes the new
  // edge and both inserted vertices, restoring the exact mesh.
  // A second point on the same edge (or otherwise degenerate) is
  // refused and the first point stays placed.
  placeFaceCleavePoint(point) {
    if (!this.cleaveArmed || this.mode !== 'face' || !this.cleaveFaceTarget) {
      return null;
    }
    if (!this.cleavePoint) {
      this.cleavePoint = {
        a: point.a,
        b: point.b,
        t: point.t,
        // Distinct placed marker when placed on a midpoint or
        // Alt edge-intersection snap.
        midpoint: point.snap?.kind === 'midpoint',
        intersection: point.snap?.kind === 'intersection',
      };
      this.emit('cleave');
      this.setStatus('Cleave: click a point on another edge');
      return { placed: true };
    }
    const first = this.cleavePoint;
    const sameEdge = (first.a === point.a && first.b === point.b)
      || (first.a === point.b && first.b === point.a);
    if (sameEdge) {
      this.setStatus('Cleave points must be on different edges');
      this.recordDiagnostic('Face cleave', 'refused',
        `both points on edge ${first.a}–${first.b}`);
      return null;
    }
    const target = this.cleaveFaceTarget;
    const nodeName = this.scene.nodes[target.nodeId]?.name ?? 'object';
    const before = serializeScene(this.scene);
    const result = cleaveFaceBetweenPoints(
      this.scene, target, first, { a: point.a, b: point.b, t: point.t },
    );
    if (!result) {
      this.setStatus('Cleave points do not split the face');
      this.recordDiagnostic('Face cleave', 'refused',
        `face ${target.index} of ${nodeName}: points `
        + `edge ${first.a}–${first.b} t=${first.t.toFixed(3)} to `
        + `edge ${point.a}–${point.b} t=${point.t.toFixed(3)} `
        + 'do not split the face');
      return null;
    }
    this.recordDiagnostic('Face cleave', 'success',
      `face ${target.index} of ${nodeName}: `
      + `edge ${first.a}–${first.b} t=${first.t.toFixed(3)}`
      + `${first.midpoint ? ' (midpoint)' : ''}`
      + `${first.intersection ? ' (edge intersection)' : ''} to `
      + `edge ${point.a}–${point.b} t=${point.t.toFixed(3)}`
      + `${point.snap?.kind === 'midpoint' ? ' (midpoint)' : ''}`
      + `${point.snap?.kind === 'intersection' ? ' (edge intersection)' : ''}`);
    this.disarmCleave();
    this.commitSnapshot(before);
    this.selectElement('face', {
      nodeId: target.nodeId, index: result.selectedFaceIndex,
    });
    this.setStatus(`Cleaved a face of ${nodeName}`);
    return result;
  }

  // Apply a dragged cleave plane (world) — Object mode sector
  // cleave. One undo step; a plane that cuts nothing leaves scene
  // and history untouched. Always disarms — JED leaves cleave
  // mode after the drag.
  cleaveWithPlane(plane, context = null) {
    this.disarmCleave();
    const endpoints = context?.start && context?.end
      ? `start ${describeCleaveEndpoint(context.start)}; `
        + `end ${describeCleaveEndpoint(context.end)}`
        + (context.view ? `; view ${context.view}` : '')
      : 'endpoints unknown';
    if (!plane) {
      this.setStatus('Cleave cancelled');
      this.recordDiagnostic('Object cleave', 'cancelled', endpoints);
      return null;
    }
    if (this.mode !== 'object') {
      this.setStatus('Cleave works in Face or Object mode');
      this.recordDiagnostic('Object cleave', 'refused',
        `works in Object mode, not ${this.mode} mode; ${endpoints}`);
      return null;
    }
    const before = serializeScene(this.scene);
    let result;
    try {
      result = cleaveObjects(this.scene, this.selection.nodes, plane);
    } catch (error) {
      // A cleave failure must never take the app down with it:
      // scene/history stay as they were (cleaveObjects plans
      // before mutating), and the log says exactly what was tried.
      this.setStatus(`Cleave failed: ${error.message}`);
      this.recordDiagnostic('Object cleave', 'failed',
        `${error.message}; ${endpoints}; ${describeCleavePlane(plane)}`);
      return null;
    }
    if (!result) {
      // A plane through the selection that still produced no
      // halves is a clip failure, not a miss — say so, in the
      // status and the log, so the next bug report is legible.
      if (planeCrossesObjects(this.scene, this.selection.nodes, plane)) {
        this.setStatus('Cleave failed: plane crosses the selection '
          + 'but produced no valid halves');
        this.recordDiagnostic('Object cleave', 'failed',
          `plane crosses the selection but produced no valid `
          + `halves; ${endpoints}; ${describeCleavePlane(plane)}`);
      } else {
        this.setStatus('Cleave line missed the selection');
        this.recordDiagnostic('Object cleave', 'refused',
          `line missed the selection; ${endpoints}; `
          + describeCleavePlane(plane));
      }
      return null;
    }
    this.recordDiagnostic('Object cleave', 'success',
      `${result.cleaved.map((entry) => entry.name).join(', ')} `
      + `cleaved in two; ${endpoints}; ${describeCleavePlane(plane)}`
      + (result.untouchedIds.length
        ? `; ${result.untouchedIds.length} untouched` : ''));
    this.commitSnapshot(before);
    this.selectNodes(result.resultIds);
    const names = result.cleaved.map((entry) => entry.name).join(', ');
    const notes = [];
    if (result.untouchedIds.length) {
      notes.push(`${result.untouchedIds.length} missed`);
    }
    if (result.clearedMaskIds.length) {
      notes.push(`${result.clearedMaskIds.length} mask assignment`
        + `${result.clearedMaskIds.length > 1 ? 's' : ''} cleared`);
    }
    if (result.clearedIntersectionIds?.length) {
      notes.push(`${result.clearedIntersectionIds.length} Intersection assignment`
        + `${result.clearedIntersectionIds.length > 1 ? 's' : ''} cleared`);
    }
    if (result.madeSingleUser?.length) {
      notes.push(`made single user: ${result.madeSingleUser.join(', ')}`);
    }
    this.setStatus(`Cleaved ${names} in two`
      + (notes.length ? ` (${notes.join('; ')})` : ''));
    return result;
  }

  // Push a pre-mutation snapshot as one undo step and publish
  // (cleave and element delete, which validate before committing).
  commitSnapshot(before) {
    // Direct-mutation paths (cleave, merge, material apply, …):
    // propagate instance edits + drop stale segment params.
    syncSharedMeshes(this.scene);
    this.reportClearedPrimitives(clearStalePrimitiveParams(this.scene));
    this.undoStack.push(before);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.pruneSelection();
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
  }

  // Numeric transform edit from the inspector (local position / rotation).
  setNodeTransform(id, { position, rotationDeg }) {
    this.mutate((scene) => {
      if (position) scene.nodes[id].position = [...position];
      if (rotationDeg) scene.nodes[id].rotationDeg = [...rotationDeg];
    });
  }

  // The sole selected element, or null when none/several are
  // selected (split/extrude act on exactly one face).
  selectedElement() {
    return this.selection.elements.length === 1
      ? this.selection.elements[0] : null;
  }

  selectedElements() {
    return this.selection.elements;
  }

  // Deduped vertex targets covered by the element set.
  elementTargets() {
    return elementTargets(this.scene, this.selection.elements);
  }

  // World centroid of whatever the inspector targets: the element
  // set when present, else the selected nodes' mesh vertices
  // (reference planes contribute their origin).
  selectionCentroidWorld() {
    if (this.selection.elements.length) {
      return elementsCentroidWorld(this.scene, this.selection.elements);
    }
    const targets = this.selection.nodes
      .flatMap((id) => nodeVertexTargets(this.scene, id));
    const centroid = targetsCentroidWorld(this.scene, targets);
    if (centroid) return centroid;
    const origins = this.selection.nodes
      .filter((id) => this.scene.nodes[id])
      .map((id) => worldPosition(this.scene, id));
    if (!origins.length) return null;
    return [0, 1, 2].map((axis) => (
      origins.reduce((sum, pos) => sum + pos[axis], 0) / origins.length
    ));
  }

  // Inspector position edit: fields show the world centroid of the
  // element set (or selected nodes), so setting one axis moves the
  // whole set by the difference along that axis. One undo step.
  setSelectionPositionAxis(axis, value) {
    if (!Number.isFinite(value)) return false;
    const centroid = this.selectionCentroidWorld();
    if (!centroid) return false;
    const delta = [0, 0, 0];
    delta[axis] = value - centroid[axis];
    if (!delta[axis]) return false;
    if (this.selection.elements.length) {
      const elements = this.selection.elements;
      this.mutate((scene) => moveElementsWorld(scene, elements, delta));
    } else {
      this.moveSelectedWorld(delta);
    }
    return true;
  }

  // Back-compat name (v1.3.0 inspector/tests).
  setElementPositionAxis(axis, value) {
    return this.setSelectionPositionAxis(axis, value);
  }

  // Inspector scale edit: relative factor about the transform
  // centre (custom pivot when enabled, else the centroid) along
  // one world axis, applied to the element set, or to the selected
  // object/group meshes when no elements are selected (reference
  // planes have no scale fields). Baked into vertices, deduped so
  // shared vertices scale once.
  scaleSelectedAxis(axis, factor) {
    if (!Number.isFinite(factor) || factor <= 0 || factor === 1) return false;
    if (this.selection.elements.length) {
      const targets = this.elementTargets();
      const centre = this.transformCentreWorld();
      if (!centre || !targets.length) return false;
      this.mutate((scene) => scaleTargetsWorld(scene, targets, centre, axis, factor));
      return true;
    }
    const roots = this.selectedRootIds();
    const instances = roots.filter(
      (id) => isLibraryInstance(this.scene, id),
    );
    const targets = roots
      .filter((id) => !isLibraryInstance(this.scene, id))
      .flatMap((id) => nodeVertexTargets(this.scene, id));
    if (!targets.length && !instances.length) return false;
    const centre = this.pivotPoint()
      ?? this.selectionCentroidWorld();
    if (!centre) return false;
    this.mutate((scene) => {
      if (targets.length) {
        scaleTargetsWorld(scene, targets, centre, axis, factor);
      }
      for (const id of instances) {
        this.scaleLibraryInstance(scene, id, axis, factor, centre);
      }
    });
    return true;
  }

  // Vertex targets the dimension fields measure/scale: the element
  // set, else selected object/group descendant meshes (reference
  // planes excluded — their Width field sizes them).
  dimensionTargets() {
    if (this.selection.elements.length) return this.elementTargets();
    return this.selection.nodes
      .flatMap((id) => nodeVertexTargets(this.scene, id));
  }

  // Current Width/Height/Depth (world bbox X/Y/Z, metres) of the
  // selection, or null when nothing measurable is selected.
  selectionDimensionsWorld() {
    const bounds = targetsBoundsWorld(this.scene, this.dimensionTargets());
    if (!bounds) return null;
    return {
      bounds,
      size: bounds.max.map((max, axis) => max - bounds.min[axis]),
      centre: bounds.max.map((max, axis) => (max + bounds.min[axis]) / 2),
    };
  }

  // Inspector dimension edit: set one bbox axis to an exact length
  // (number = metres, string may carry units: 23.75ft, 23'9", 6in,
  // 250cm). Vertices scale along that world axis about the bbox
  // centre — the anchor stays put, other axes unchanged, group
  // descendants move with the scale because their world vertices
  // are what scale. One undo step. Invalid/zero/negative and
  // zero-size axes (a flat face's normal axis) refuse with status
  // + diagnostics and leave the scene untouched.
  setSelectionDimensionAxis(axis, input) {
    const names = ['Width', 'Height', 'Depth'];
    const name = names[axis] ?? 'Dimension';
    const refuse = (reason) => {
      this.setStatus(`${name} not set: ${reason}`);
      this.recordDiagnostic('Set dimension', 'refused',
        `${name} ${JSON.stringify(String(input))} — ${reason}`);
      return false;
    };
    const metres = parseLengthToMetres(input, this.unitSystem);
    if (metres === null) return refuse(this.unitSystem === 'imperial'
        ? 'not a length (try 2.5, 2.5ft, 5\' 9 1/2")'
        : 'not a length (try 2.5, 2.5m, 23.75ft)');
    if (metres <= 0) return refuse('size must be greater than zero');
    const targets = this.dimensionTargets();
    const dims = this.selectionDimensionsWorld();
    if (!dims || !targets.length) return refuse('nothing measurable selected');
    const current = dims.size[axis];
    if (!(current > 1e-9)) {
      return refuse(`current ${name.toLowerCase()} is 0 — nothing to scale`);
    }
    if (Math.abs(metres - current) < 1e-9) {
      this.setStatus(`${name} already ${this.lengthText(current)}`);
      return true;
    }
    const factor = metres / current;
    const roots = this.selectedRootIds();
    const instances = roots.filter(
      (id) => isLibraryInstance(this.scene, id),
    );
    const ordinaryTargets = roots
      .filter((id) => !isLibraryInstance(this.scene, id))
      .flatMap((id) => nodeVertexTargets(this.scene, id));
    this.mutate((scene) => {
      if (ordinaryTargets.length) {
        scaleTargetsWorld(scene, ordinaryTargets, dims.centre, axis, factor);
      }
      for (const id of instances) {
        this.scaleLibraryInstance(scene, id, axis, factor, dims.centre);
      }
    });
    const shown = typeof input === 'string' && /[a-z'"]/i.test(input)
      ? `${this.lengthText(metres)} (${input.trim()})`
      : this.lengthText(metres);
    this.setStatus(`${name} set to ${shown}`);
    this.recordDiagnostic('Set dimension', 'success',
      `${name} ${this.lengthText(current)} -> ${shown}, `
      + 'anchored at bbox centre');
    return true;
  }

  // Inspector rotation edit: delta degrees about the transform
  // centre (custom pivot when enabled, else the centroid) around
  // one world axis. Element sets rotate their deduped vertices;
  // node selections orbit rigidly about the centre (locked
  // reference planes excluded, like the gizmo). The absolute
  // Rotation fields still set a single node's own rotation.
  rotateSelectedAxis(axis, degrees) {
    if (!Number.isFinite(degrees) || !degrees) return false;
    const centre = this.transformCentreWorld();
    if (!centre) return false;
    if (this.selection.elements.length) {
      const targets = this.elementTargets();
      if (!targets.length) return false;
      let rotated = false;
      this.mutate((scene) => {
        rotated = rotateTargetsWorld(scene, targets, centre, axis, degrees);
      });
      return rotated;
    }
    const roots = this.selectedRootIds().filter((id) => {
      const node = this.scene.nodes[id];
      return node && !(node.kind === 'reference' && node.locked);
    });
    if (!roots.length) return false;
    let rotated = false;
    this.mutate((scene) => {
      rotated = roots.map((id) => rotateNodeWorldAbout(
        scene, id, centre, axis, degrees,
      )).some(Boolean);
    });
    return rotated;
  }

  moveSelectedWorld(delta) {
    // A selected element set moves as a unit (shared vertices pull
    // adjacent faces, deduped); otherwise whole nodes move.
    if (this.selection.elements.length) {
      const elements = this.selection.elements;
      this.mutate((scene) => moveElementsWorld(scene, elements, delta));
      return;
    }
    // Locked reference planes don't move, even when selected via the
    // outliner (a group containing one still moves as a unit).
    const ids = this.selectedRootIds().filter((id) => {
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

  // --- materials ----------------------------------------------------------------
  // Scene library (model/materials.js). Create/duplicate/delete/
  // apply are one undo step each; property edits stream transiently
  // during slider/colour drags with history begun once by the panel
  // (same pattern as reference opacity), or commit as one step.

  selectMaterial(materialId) {
    if (!this.scene.materials[materialId]
      || materialId === this.selectedMaterialId) return;
    this.selectedMaterialId = materialId;
    this.emit('materials');
  }

  createMaterial() {
    const id = this.mutate((scene) => createMaterial(scene));
    this.selectedMaterialId = id;
    this.emit('materials');
    this.setStatus(`Created ${this.scene.materials[id].name}`);
    return id;
  }

  duplicateMaterial(materialId = this.selectedMaterialId) {
    if (!this.scene.materials[materialId]) return null;
    const id = this.mutate((scene) => duplicateMaterial(scene, materialId));
    this.selectedMaterialId = id;
    this.emit('materials');
    this.setStatus(`Duplicated to ${this.scene.materials[id].name}`);
    return id;
  }

  materialUsedByLibrary(materialId) {
    return Object.values(this.scene.nodes).some((node) => (
      node.kind === 'object' && isLibraryInternal(this.scene, node.id)
      && (node.materialId === materialId
        || (node.mesh?.faceMaterials ?? []).includes(materialId))
    ));
  }

  deleteMaterial(materialId = this.selectedMaterialId) {
    const material = this.scene.materials[materialId];
    if (!material) return null;
    if (this.materialUsedByLibrary(materialId)) {
      this.setStatus(`${material.name} is used by a library item — `
        + 'transform-only; open the item JSON to edit it');
      return null;
    }
    const cleared = this.mutate((scene) => deleteMaterial(scene, materialId));
    this.pruneMaterialSelection();
    this.emit('materials');
    this.setStatus(`Deleted ${material.name}`
      + (cleared ? ` (${cleared} assignment${cleared === 1 ? '' : 's'} cleared)` : ''));
    return cleared;
  }

  updateMaterial(materialId, patch, { transient = false } = {}) {
    if (!this.scene.materials[materialId]) return null;
    if (this.materialUsedByLibrary(materialId)) {
      if (!transient) {
        this.setStatus('Material is used by a library item — '
          + 'transform-only; open the item JSON to edit it');
      }
      return null;
    }
    if (transient) {
      let updated = null;
      this.mutateTransient((scene) => {
        updated = updateMaterial(scene, materialId, patch);
      });
      this.emit('materials');
      return updated;
    }
    const updated = this.mutate(
      (scene) => updateMaterial(scene, materialId, patch),
    );
    this.emit('materials');
    return updated;
  }

  // Apply a material to the selection (inspector Material
  // dropdown; null clears to the default colour): faces/edges/
  // vertices assign face overrides (adjacent faces for edge/vertex),
  // objects/groups set the default and clear overrides. Choosing
  // the already-effective material is a no-op (no history).
  applyMaterial(materialId = this.selectedMaterialId) {
    const material = materialId
      ? this.scene.materials[materialId] : null;
    if (materialId && !material) {
      this.setStatus('Create a material first');
      this.recordDiagnostic('Apply material', 'refused',
        'no material exists yet');
      return null;
    }
    const name = material?.name ?? 'Default color';
    if (this.refuseLibraryEdit('Apply material')) return null;
    const before = serializeScene(this.scene);
    const result = applyMaterialToSelection(
      this.scene, this.selection, materialId ?? null,
    );
    if (!result.faces && !result.objects) {
      this.setStatus('Select faces or objects first');
      this.recordDiagnostic('Apply material', 'refused',
        `${name}: nothing selected to apply to`);
      return result;
    }
    if (serializeScene(this.scene) === before) {
      this.setStatus(`${name} already applied`);
      return result;
    }
    if (material) this.selectedMaterialId = materialId;
    this.recordDiagnostic('Apply material', 'success',
      `${name} to ${result.objects} object(s), `
      + `${result.faces} face(s)`);
    this.commitSnapshot(before);
    this.emit('materials');
    this.setStatus(result.objects
      ? `Applied ${name} to ${result.objects} `
        + `object${result.objects === 1 ? '' : 's'}`
      : `Applied ${name} to ${result.faces} `
        + `face${result.faces === 1 ? '' : 's'}`);
    return result;
  }

  // --- texture copy/paste + per-face transform --------------------------------
  // Ctrl+Shift+C / Ctrl+Shift+V (controller.js) and Edit menu.
  // Object mode copies whole objects; Face mode the selected
  // faces; Edge/Vertex their adjacent faces. Paste mirrors that
  // onto the selection (materials.js capture/pasteTextureClipboard).

  canCopyTexture() {
    return this.mode === 'object'
      ? this.selection.nodes.length > 0
      : this.selection.elements.length > 0;
  }

  canPasteTexture() {
    return Boolean(this.textureClipboard) && this.canCopyTexture();
  }

  copyTexture() {
    const clipboard = captureTextureClipboard(
      this.scene, this.selection, this.mode,
    );
    if (!clipboard) {
      this.setStatus(this.mode === 'object'
        ? 'Select an object first, then Copy Texture'
        : 'Select a face first, then Copy Texture');
      this.recordDiagnostic('Copy texture', 'refused', 'nothing selected');
      return null;
    }
    this.textureClipboard = clipboard;
    const count = clipboard.kind === 'faces'
      ? clipboard.faces.length : clipboard.objects.length;
    const noun = clipboard.kind === 'faces' ? 'face' : 'object';
    this.setStatus(`Copied texture from ${count} ${noun}`
      + `${count === 1 ? '' : 's'} — Ctrl+Shift+V pastes it`);
    this.recordDiagnostic('Copy texture', 'success',
      `${count} ${noun}(s), mode ${this.mode}`);
    this.emit('selection');
    return clipboard;
  }

  pasteTexture() {
    if (!this.textureClipboard) {
      this.setStatus('Copy a texture first (Ctrl+Shift+C)');
      this.recordDiagnostic('Paste texture', 'refused', 'clipboard empty');
      return null;
    }
    if (this.refuseLibraryEdit('Paste texture')) return null;
    const before = serializeScene(this.scene);
    const result = pasteTextureClipboard(
      this.scene, this.selection, this.mode, this.textureClipboard,
    );
    if (!result.faces && !result.objects) {
      this.setStatus(this.textureClipboard.kind === 'faces'
        ? 'Select a face first, then Paste Texture'
        : 'Select an object first, then Paste Texture');
      this.recordDiagnostic('Paste texture', 'refused', 'no target selected');
      return result;
    }
    if (serializeScene(this.scene) === before) {
      this.setStatus('Texture already matches');
      return result;
    }
    this.commitSnapshot(before);
    this.emit('materials');
    const count = result.faces || result.objects;
    const noun = result.faces ? 'face' : 'object';
    this.setStatus(`Pasted texture onto ${count} ${noun}`
      + `${count === 1 ? '' : 's'}`);
    this.recordDiagnostic('Paste texture', 'success',
      `${count} ${noun}(s), mode ${this.mode}`);
    return result;
  }

  // Distinct texture transforms on the selected faces (inspector
  // Texture section readout; [] outside element selection).
  selectedFaceTextures() {
    return selectionFaceTextures(this.scene, this.selection);
  }

  // Inspector Texture fields: set offset/scale/rotation on every
  // selected face as one undo step. Identity clears to null.
  setFaceTexture(transform) {
    if (this.refuseLibraryEdit('Texture transform')) return null;
    const before = serializeScene(this.scene);
    const faces = setSelectionFaceTexture(
      this.scene, this.selection, transform,
    );
    if (!faces) {
      this.setStatus('Select a face first');
      return null;
    }
    if (serializeScene(this.scene) === before) return faces;
    this.commitSnapshot(before);
    this.setStatus(`Texture transform set on ${faces} face`
      + `${faces === 1 ? '' : 's'}`);
    this.recordDiagnostic('Texture transform', 'success',
      `${faces} face(s): offset ${transform?.offset ?? [0, 0]}, `
      + `scale ${transform?.scale ?? [1, 1]}, `
      + `rotation ${transform?.rotation ?? 0}°`);
    return faces;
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
    // Legacy boolean patch maps onto the tri-state (and vice
    // versa normalizeReference keeps the mirror synced).
    const fields = { ...patch };
    if (fields.visibility === undefined && fields.visible !== undefined) {
      fields.visibility = fields.visible === false ? 'off' : 'on';
    }
    const apply = (scene) => normalizeReference(
      Object.assign(scene.nodes[id], fields),
    );
    if (transient) {
      this.mutateTransient(apply);
      this.emit('selection'); // inspector readouts follow the slider
    } else {
      this.mutate(apply);
    }
  }

  // Pending crop edit (display fractions or null). Transient form
  // streams during preview drags; caller begins history once.
  setReferenceCrop(id, crop, { transient = false } = {}) {
    if (this.scene.nodes[id]?.kind !== 'reference') return false;
    this.updateReference(id, { crop: normalizeCrop(crop) }, { transient });
    return true;
  }

  resetReferenceCrop(id) {
    const node = this.scene.nodes[id];
    if (node?.kind !== 'reference' || !normalizeCrop(node.crop)) return false;
    this.updateReference(id, { crop: null });
    this.setStatus(`${node.name}: crop reset`);
    this.recordDiagnostic('Reset crop', 'success', node.name);
    return true;
  }

  // Bake a pending crop: caller supplies the cropped image (pixels
  // outside dropped, see cropReferenceImage); width/aspect/baked
  // offset adjust so world appearance is unchanged, crop clears —
  // afterwards it is simply an uncropped image. One undo step.
  applyReferenceCrop(id, { image, aspect } = {}) {
    const node = this.scene.nodes[id];
    if (node?.kind !== 'reference' || !normalizeCrop(node.crop) || !image) {
      this.recordDiagnostic('Apply crop', 'refused',
        node ? `${node.name}: no pending crop` : 'no reference selected');
      return false;
    }
    const fields = appliedCropFields(node, aspect);
    this.mutate((scene) => normalizeReference(
      Object.assign(scene.nodes[id], { image, ...fields }),
    ));
    this.setStatus(`${node.name}: crop applied (outside pixels dropped)`);
    this.recordDiagnostic('Apply crop', 'success',
      `${node.name}: width ${this.lengthText(fields.width)}, crop cleared`);
    return true;
  }

  // Re-orient a plane to face a view, keeping its position.
  alignReference(id, view) {
    const node = this.scene.nodes[id];
    if (node?.kind !== 'reference') return;
    this.mutate((scene) => {
      scene.nodes[id].rotationDeg = referenceRotationForView(view);
      // Align names the quad's total orientation: a baked
      // rotation from Apply Transforms would otherwise tilt it
      // away from the view again. The baked offset stays.
      scene.nodes[id].bakedRotationDeg = [0, 0, 0];
    });
    this.setStatus(`${node.name} aligned to the ${view} view`);
  }

  // Replace the whole scene (scene-library switch / new /
  // import-as-new): history and selection reset so undo can
  // never cross into another scene and autosave over it.
  replaceScene(scene, { status = null, diagnostic = null } = {}) {
    if (this.insetArmed) this.cancelInset();
    this.cancelFaceArrowDrag();
    this.disarmCleave();
    this.clearIsolationForSceneReplace();
    this.scene = scene;
    this.primitiveAddSequence = 0;
    ensureSceneMaterials(this.scene);
    this.selectedMaterialId =
      Object.keys(this.scene.materials)[0] ?? null;
    this.selection = emptySelection();
    this.undoStack = [];
    this.redoStack = [];
    this.emit('scene');
    this.emit('selection');
    this.emit('history');
    if (status) this.setStatus(status);
    if (diagnostic) {
      this.recordDiagnostic(
        diagnostic.label, 'success', diagnostic.detail,
      );
    }
  }

  // --- import / export ------------------------------------------------------------
  exportScene() {
    return serializeScene(this.scene);
  }

  importScene(json) {
    // A library item opened directly loads its default variant
    // as an editable scene (re-export preserves id/createdAt/
    // other variants). Packs place via Import Library Item(s).
    let parsed = null;
    try {
      parsed = typeof json === 'string' ? JSON.parse(json) : json;
    } catch { parsed = null; }
    if (isLibraryFileData(parsed)) {
      const items = parseLibraryFile(parsed);
      if (items.length !== 1) {
        throw new Error('That is a library pack — use '
          + 'File > Import Library Item(s) to place its items');
      }
      const [item] = items;
      if (this.insetArmed) this.cancelInset();
      this.clearIsolationForSceneReplace();
      this.beginHistory();
      this.scene = sceneFromLibraryItem(item);
      this.primitiveAddSequence = 0;
      this.pruneMaterialSelection();
      this.clearSelection();
      const rootId = this.scene.roots[0];
      if (rootId) this.selectNodes([rootId]);
      this.emit('scene');
      this.setStatus(`Editing library item “${item.metadata.name}” `
        + `(${item.variants.length} variant(s)) — Export Library `
        + 'Item to save changes');
      this.recordDiagnostic('Open library item', 'success',
        `${item.metadata.name} [${item.metadata.id}]`);
      return;
    }
    // Throws on bad input, scene untouched; a corrupt hierarchy
    // is repaired and reported instead of failing the import.
    const { scene, repairReport } = deserializeSceneWithReport(json);
    const repairSummary = hierarchyRepairSummary(repairReport);
    if (this.insetArmed) this.cancelInset();
    this.clearIsolationForSceneReplace();
    this.beginHistory();
    this.scene = scene;
    this.primitiveAddSequence = 0;
    this.pruneMaterialSelection();
    this.clearSelection();
    this.emit('scene');
    this.setStatus(repairSummary
      ? `Scene imported — hierarchy repaired: ${repairSummary}`
      : 'Scene imported');
    this.recordDiagnostic('Import scene', 'success',
      `${Object.keys(scene.nodes).length} node(s) imported`
      + (repairSummary ? `; repaired: ${repairSummary}` : ''));
  }
}
