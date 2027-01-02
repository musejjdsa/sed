// Three.js rendering of the model + picking helpers.
// The model (src/model) is the source of truth; this view rebuilds a
// disposable Three scene graph from it on every change (scenes here are
// small, so a full rebuild is simpler and always correct). Reference
// image planes are scene nodes drawn as unlit textured planes in every
// render mode; their depth setting orders them against grid + model.
// Three.js draws the whole opaque pass before the transparent pass,
// so a transparent 'behind' plane would paint over opaque boxes no
// matter its renderOrder. Instead: 'behind' at full opacity joins
// the opaque pass first (renderOrder -2, no depth test/write), so
// boxes draw over it and the transparent grid (-1) draws over both;
// 'behind' below full opacity stays transparent (renderOrder -2)
// but depth-tests, so the opaque model's depth occludes it. Its
// border depth-tests too, so it never overlays the model. Ordinary
// object edges are transparent materials at renderOrder 2, so they
// draw after the grid even when coplanar with it (a grid-aligned
// cube's edges stay discernible in ortho panes); depth testing
// still hides edges behind opaque faces and 'normal' reference
// planes (renderOrder 1, depth-writing). 'front' (renderOrder 7,
// no depth test) overlays the model for tracing.

import * as THREE from 'three';
import { edgesOf, faceNormal, triangulateFace, triangulatePolygon } from '../model/mesh-data.js';
import {
  activeVertexObjectIds, booleanModifierTarget, descendantsOf,
  frameBoundsWorld, intersectionSetsApplyingTo,
  intersectionsApplyingTo, isBooleanModifier,
  isIntersection, masksApplyingTo, sceneBoundsWorld,
  selectionBoundsWorld, worldMatrix,
  worldPosition,
} from '../model/scene-model.js';
import {
  isReferencePickable, referenceCenter, referenceCorners,
  referenceDisplaySize, referenceUV,
} from '../model/reference.js';
import { effectiveVisibility } from '../model/visibility.js';
import {
  figureBillboardBasis, figureDetailLinesMetres, figureOutlineMetres,
  figurePlanParts, figureVariant, figureWidth, isFigurePickable,
} from '../model/figure.js';
import { effectiveLocked } from '../model/locking.js';
import {
  isolationDisplayVisibility, isolatedNodeIds,
} from '../model/isolation.js';
import { transformPoint, transformDirection } from '../model/mat4.js';
import { isEdgeOn, pickEdgeOnFaces } from './face-picking.js';
import {
  occlusionPicking, occlusionEpsilon, orderPickCandidates, visibleFaceHits,
} from './picking.js';
import { booleanMeshes } from '../model/csg.js';
import { buildFloorGrid, buildGrid, disposeObject } from './grid.js';
import { floorGridSpec } from './floor-grid.js';
import {
  GRID_EXTENT_SCALE, gridViewState, needsGridRebuild,
} from './grid-coverage.js';
import { isRenderMode } from './render-modes.js';
import { WALK_PLAYER_COLOR } from '../model/walkthrough.js';
import { normalLinePositions } from './normals.js';
import {
  perspectiveCameraColor, perspectiveCameraFrustum,
} from './perspective-camera.js';
import { candidatesInRect } from './marquee.js';
import { nearestEdgePoint2D } from '../model/cleave.js';
import { elementKey } from '../app/store.js';
import { faceMaterial } from '../model/materials.js';
import {
  faceTextureUV, normalizeFaceTextures,
} from '../model/textures.js';
import {
  BUMP_TEXTURE_SIZE, generateBumpHeightfield, normalizeMaterialBump,
} from '../model/bump.js';
import {
  ACCENT, INTERSECTION_TINT, MASK_TINT, RENDER_ORDER,
  edgeOnHoverStyle, elementStyle,
  elementVisualState, objectEdgeColor, objectHoverStyle,
  overlayDepthSettings,
} from './highlight.js';
import {
  fitGizmoToViewport, gizmoHandles, gizmoViewportVisibility,
  pickGizmoHandle, pickFaceArrow as pickFaceArrowAt,
} from './gizmo.js';

const NORMAL_COLOR = '#2ee66b'; // face-normal arrows, distinct from both

const toVector3 = ([x, y, z]) => new THREE.Vector3(x, y, z);

// Triangulate polygon faces (ear-clipped, so concave faces fill
// only their own surface) into a flat-shaded BufferGeometry,
// grouped by effective material (face override, else object default)
// so one mesh draws with a material array. userData.triangleFaceIds
// maps each rendered triangle back to its model face index for
// picking; userData.materialIds is the group order (null = legacy
// flat-colour fallback).
// UVs are world-space planar projections (textures.js): the
// caller passes the node's world matrix, each face's world
// normal picks the projection plane, and the per-face transform
// (mesh.faceTextures) scales/rotates/offsets. Neighbouring
// coplanar faces share one continuous texture space.
const buildFaceGeometry = (scene, node, matrix) => {
  const mesh = node.mesh;
  const faceTextures = normalizeFaceTextures(mesh);
  const byMaterial = new Map();
  mesh.faces.forEach((face, faceIndex) => {
    const materialId = faceMaterial(scene, node, faceIndex)?.id ?? null;
    if (!byMaterial.has(materialId)) byMaterial.set(materialId, []);
    byMaterial.get(materialId).push(faceIndex);
  });
  const positions = [];
  const uvs = [];
  const triangleFaceIds = [];
  const materialIds = [];
  const groups = [];
  for (const [materialId, faceIndices] of byMaterial) {
    const start = triangleFaceIds.length * 3;
    const texture = materialId
      ? scene.materials[materialId]?.texture ?? null : null;
    for (const faceIndex of faceIndices) {
      const face = mesh.faces[faceIndex];
      const worldNormal = transformDirection(
        matrix, faceNormal(mesh, faceIndex),
      );
      const normalLength = Math.hypot(...worldNormal) || 1;
      const unitNormal = worldNormal.map((c) => c / normalLength);
      for (const triangle of triangulateFace(mesh, face)) {
        for (const vi of triangle) {
          positions.push(...mesh.vertices[vi]);
          uvs.push(...faceTextureUV(
            transformPoint(matrix, mesh.vertices[vi]),
            unitNormal, texture, faceTextures[faceIndex],
          ));
        }
        triangleFaceIds.push(faceIndex);
      }
    }
    groups.push({
      start,
      count: triangleFaceIds.length * 3 - start,
      materialIndex: materialIds.length,
    });
    materialIds.push(materialId);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  for (const group of groups) {
    if (group.count) geometry.addGroup(group.start, group.count, group.materialIndex);
  }
  geometry.userData.triangleFaceIds = triangleFaceIds;
  geometry.userData.materialIds = materialIds;
  return geometry;
};

const buildEdgeGeometry = (mesh) => {
  const positions = [];
  for (const [a, b] of edgesOf(mesh)) {
    positions.push(...mesh.vertices[a], ...mesh.vertices[b]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geometry;
};

export class ThreeView {
  constructor(container, store, rig, renderMode = 'rendered', gridVisible = true) {
    this.container = container;
    this.store = store;
    this.rig = rig;
    // This pane's grid toggle (layout-owned, persisted): ortho
    // view-plane grid or Perspective floor grid.
    this.gridVisible = gridVisible !== false;
    // 'rendered' | 'solids' | 'wireframe' — this pane only; see
    // render-modes.js. Materials are chosen per mode in rebuild().
    this.renderMode = isRenderMode(renderMode) ? renderMode : 'rendered';
    this.hover = null; // {kind:'vertex'|'edge'|'face'|'object', ...} or null
    this.gizmoHover = null; // gizmo handle id under the cursor (this pane)
    this.gizmoActive = null; // gizmo handle id being dragged (this pane)
    this.faceArrowHover = false; // face arrow under cursor (this pane)
    this.raycaster = new THREE.Raycaster();
    this.pickMeshes = []; // face meshes with userData.nodeId
    this.referencePickMeshes = []; // pickable reference planes only
    this.figurePickMeshes = []; // pickable figure sprites/plan discs
    this.figureViews = new Map(); // id -> { group, sprite, plan, feet }
    this.textureCache = new Map(); // image data URL -> THREE.Texture
    this.bumpCache = new Map(); // 'preset|scale' -> THREE.DataTexture
    this.renderQueued = false;
    this.csgCache = new Map(); // world-geometry key -> subtractMeshes result
    this.gridState = null; // gridViewState the current grid was built for
    this.visibilityCache = new Map(); // point+camera -> isPointVisible
    this.cachedWidth = 0; // CSS px, refreshed in resize() — reading
    this.cachedHeight = 0; // clientWidth/Height per pointermove can
    // force layout, so pan/drag math uses these instead.

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setClearColor(0x000000, 0); // transparent over the pane backdrop
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.append(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x334155, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(6, 10, 4);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xbfd4ff, 0.5);
    fill.position.set(-6, 3, -6);
    this.scene.add(fill);

    this.gridGroup = new THREE.Group();
    this.modelGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();
    // Perspective-camera frustums (ortho panes only), rebuilt
    // independently of the selection overlay so orbiting a
    // Perspective pane updates ortho panes without touching
    // their model/selection geometry.
    this.cameraOverlayGroup = new THREE.Group();
    // Walkthrough player box (model/walkthrough.js walkPlayerBox),
    // drawn only in the panes that are not the walkthrough pane.
    // Overlay-only: never in pickMeshes, never a scene node.
    // Meshes are built once and re-transformed per update, so
    // following the player every frame allocates nothing.
    this.walkPlayerGroup = new THREE.Group();
    this.walkPlayerGroup.visible = false;
    this.walkPlayerParts = null;
    this.cameraLabelTextures = new Map(); // label+colour -> texture
    // Set by modeler-app: called when this pane's Perspective
    // camera aspect changes on resize, so ortho panes redraw
    // the frustum with the new aspect live.
    this.onCameraChange = null;
    this.scene.add(
      this.gridGroup, this.modelGroup, this.overlayGroup,
      this.cameraOverlayGroup, this.walkPlayerGroup,
    );

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.rebuild();
  }

  setRenderMode(mode) {
    if (!isRenderMode(mode) || mode === this.renderMode) return;
    this.renderMode = mode;
    this.rebuild();
  }

  // Show/hide the walkthrough player box in this pane. `box` is
  // walkPlayerBox(state) or null (walkthrough pane itself, or
  // not walking). Translucent fill + full-opacity edges + nose
  // cone at eye height, depth-test off so the character reads
  // through walls in the stacked views; distinct pink, above
  // model/highlights, below the gizmo. Follows move/turn/scale
  // live — modeler-app calls this every walk frame.
  setWalkthroughPlayer(box) {
    if (!box) {
      if (this.walkPlayerGroup.visible) {
        this.walkPlayerGroup.visible = false;
        this.requestRender();
      }
      return;
    }
    if (!this.walkPlayerParts) {
      const unitBox = new THREE.BoxGeometry(1, 1, 1);
      const fill = new THREE.Mesh(unitBox, new THREE.MeshBasicMaterial({
        color: WALK_PLAYER_COLOR, transparent: true, opacity: 0.16,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      }));
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(unitBox),
        new THREE.LineBasicMaterial({
          color: WALK_PLAYER_COLOR, transparent: true, opacity: 1,
          depthTest: false, depthWrite: false,
        }),
      );
      const noseShaft = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(), new THREE.Vector3(),
        ]),
        edges.material,
      );
      const noseCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.5, 1, 20),
        new THREE.MeshBasicMaterial({
          color: WALK_PLAYER_COLOR, transparent: true, opacity: 0.95,
          depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        }),
      );
      const eye = new THREE.Mesh(
        new THREE.SphereGeometry(0.5, 16, 12), noseCone.material,
      );
      this.walkPlayerParts = { fill, edges, noseShaft, noseCone, eye };
      for (const part of Object.values(this.walkPlayerParts)) {
        part.renderOrder = RENDER_ORDER.walkPlayer;
        part.frustumCulled = false;
        this.walkPlayerGroup.add(part);
      }
    }
    const { fill, edges, noseShaft, noseCone, eye } = this.walkPlayerParts;
    for (const part of [fill, edges]) {
      part.position.set(...box.center);
      part.scale.set(...box.size);
      // Local -Z is the facing way: rotation.y = -yaw maps it
      // onto walkForward(yaw).
      part.rotation.set(0, -box.yaw, 0);
    }
    const shaftPositions = noseShaft.geometry.getAttribute('position');
    shaftPositions.setXYZ(0, ...box.eye);
    shaftPositions.setXYZ(1, ...box.noseTip);
    shaftPositions.needsUpdate = true;
    const forward = toVector3(box.forward);
    noseCone.position.copy(toVector3(box.noseBase))
      .addScaledVector(forward, box.noseLength / 2);
    noseCone.scale.set(
      box.radius * 0.7, box.noseLength, box.radius * 0.7,
    );
    noseCone.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0), forward,
    );
    eye.position.set(...box.eye);
    eye.scale.setScalar(box.radius * 0.28);
    this.walkPlayerGroup.visible = true;
    this.requestRender();
  }

  // Face + edge materials for one object in this pane's render mode.
  // Selection must read in every mode: accent edges for a selected
  // object in Object mode, default dark unselected edges over fills
  // and subdued slate in Wireframe (highlight.js), plus
  // emissive (rendered) / lightened fill (solids). Wireframe
  // faces use an invisible material — the mesh stays in pickMeshes,
  // so face/vertex/edge picking and dragging are unaffected.
  materialsFor(node, selected, {
    ghost = false, ghostTint = MASK_TINT,
    visibilityGhost = false, materialIds = [null],
  } = {}) {
    // Ghost visibility (outliner eye): faint fill + outline in
    // the Appearance ghost colour, depth-tested so On solids
    // occlude it, never depth-writing, never pickable (callers
    // keep it out of pickMeshes) and never accent-selected —
    // non-disruptive in every render mode. Wireframe is already
    // outline-only, so only its edges take the ghost style.
    if (visibilityGhost) {
      const cfg = this.store.ghostSettings;
      const showFill = this.renderMode !== 'wireframe'
        && !cfg.outlineOnly && cfg.opacity > 0;
      return {
        face: new THREE.MeshBasicMaterial({
          color: cfg.color,
          transparent: true,
          opacity: showFill ? cfg.opacity : 0,
          visible: showFill,
          depthTest: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
        edge: new THREE.LineBasicMaterial({
          color: cfg.color,
          transparent: true,
          opacity: cfg.edgeOpacity,
          depthTest: true,
          depthWrite: false,
        }),
      };
    }
    const edge = (extra = {}) => new THREE.LineBasicMaterial({
      color: objectEdgeColor({
        selected, ghost, ghostTint,
        mode: this.store.mode, renderMode: this.renderMode,
      }),
      // Transparent even when not a ghost, purely so the
      // renderOrder layering above the grid applies.
      transparent: true,
      ...extra,
    });
    if (this.renderMode === 'wireframe') {
      // Accent is reserved for the selected element (Object mode:
      // the selected object); unselected edges are subdued slate
      // here — dark-on-dark was indiscernible against the grid and
      // viewport — so the selected edge still stands out.
      return {
        face: new THREE.MeshBasicMaterial({ visible: false }),
        edge: edge(),
      };
    }
    // One face material per geometry group, in materialIds order.
    // A null id is the legacy flat-colour fallback (object colour,
    // default roughness/metalness, opaque).
    const faceFor = (materialId) => {
      const material = materialId
        ? this.store.scene.materials[materialId] : null;
      const color = material?.color ?? node.color;
      // A textured material shows its image (white base so the
      // image is untinted; selection/ghost tints still multiply).
      const map = material?.texture?.image
        ? this.textureFor(material.texture.image) : null;
      if (this.renderMode === 'solids') {
        const fill = new THREE.Color(map ? '#ffffff' : color);
        if (ghost) fill.lerp(new THREE.Color(ghostTint), 0.45);
        if (selected && !map) fill.lerp(new THREE.Color('#ffffff'), 0.22);
        const opacity = ghost ? 0.38 : (material?.opacity ?? 1);
        return new THREE.MeshBasicMaterial({
          map,
          color: fill,
          transparent: ghost || opacity < 1,
          opacity,
          // Masks ghost through other solids (no depth test,
          // translucent) so a mask inside its target stays visible
          // for positioning. Translucent materials don't write
          // depth, so interior/back faces show through.
          depthTest: !ghost,
          depthWrite: !ghost && opacity >= 1,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
      }
      const opacity = material?.opacity ?? 1;
      const emissive = new THREE.Color(material?.emissive ?? '#000000');
      if (selected) {
        emissive.add(new THREE.Color(color).multiplyScalar(0.25));
      }
      // Procedural relief (bump.js): Rendered panes only — Solids
      // is unlit flat colour with nothing to shade. Same UVs as
      // the image texture, so it works untextured too and the
      // per-face transform applies to both.
      const bump = normalizeMaterialBump(material?.bump);
      return new THREE.MeshStandardMaterial({
        map,
        bumpMap: bump && bump.strength > 0
          ? this.bumpTextureFor(bump) : null,
        bumpScale: bump?.strength ?? 1,
        color: map ? '#ffffff' : color,
        roughness: material?.roughness ?? 0.65,
        metalness: material?.metalness ?? 0.05,
        opacity,
        transparent: opacity < 1,
        depthWrite: opacity >= 1,
        flatShading: true,
        emissive,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
    };
    const faces = materialIds.map(faceFor);
    return {
      face: faces.length === 1 ? faces[0] : faces,
      edge: edge(this.renderMode === 'solids'
        ? { opacity: ghost ? 0.9 : 1, depthTest: !ghost }
        : {}),
    };
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.cachedWidth = w;
    this.cachedHeight = h;
    this.renderer.setSize(w, h);
    const aspectBefore = this.rig.aspect;
    this.rig.setAspect(w / h);
    this.rebuildGrid();
    this.rebuildOverlay(); // gizmo size is screen-constant
    this.requestRender();
    // A Perspective pane's aspect is part of its frustum shape:
    // let the app refresh the ortho panes' camera overlays.
    if (!this.rig.isOrtho && this.rig.aspect !== aspectBefore) {
      this.onCameraChange?.();
    }
  }

  get width() { return this.cachedWidth || this.container.clientWidth; }

  get height() { return this.cachedHeight || this.container.clientHeight; }

  requestRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      // Figures billboard per pane: re-aim at this camera right
      // before drawing, so orbiting/panning/walking never leaves
      // a sprite edge-on (rebuilds only happen on model changes).
      this.updateFigureBillboards();
      this.renderer.render(this.scene, this.rig.camera);
    });
  }

  setGridVisible(visible) {
    const value = Boolean(visible);
    if (value === this.gridVisible) return;
    this.gridVisible = value;
    this.rebuildGrid();
  }

  clearGrid() {
    if (!this.gridState) return;
    for (const child of [...this.gridGroup.children]) disposeObject(child);
    this.gridGroup.clear();
    this.gridState = null;
  }

  // Rebuild the grid only when the cached one no longer covers the
  // view (grid-coverage.js). This runs on every pan pointermove, so
  // the common case must be a cheap state comparison — rebuilding
  // fresh geometry/materials per move (and leaking the old GPU
  // buffers) was the jumpy-panning bug. The ortho grid is built
  // covering GRID_EXTENT_SCALE x the frustum, so ordinary pans
  // reuse it; the Perspective floor disc is cached on its spec
  // (centre snapped to the drawn step, so small pans reuse it).
  rebuildGrid() {
    if (!this.gridVisible) {
      this.clearGrid();
      this.requestRender();
      return;
    }
    if (!this.rig.isOrtho) {
      this.rebuildFloorGrid();
      return;
    }
    const settingsKey = JSON.stringify(this.store.gridSettings);
    const next = gridViewState({
      view: this.rig.view,
      def: this.rig.def,
      center: this.rig.center,
      frustumHeight: this.rig.frustumHeight,
      aspect: this.rig.aspect,
      cell: this.store.grid.cell,
    });
    if (this.gridState?.kind === 'ortho'
      && this.gridState.settingsKey === settingsKey
      && !needsGridRebuild(this.gridState.state, next)) {
      this.requestRender();
      return;
    }
    this.clearGrid();
    const grid = buildGrid({
      def: this.rig.def,
      center: this.rig.center,
      frustumHeight: this.rig.frustumHeight,
      aspect: this.rig.aspect,
      cell: this.store.grid.cell,
      extentScale: GRID_EXTENT_SCALE,
      settings: this.store.gridSettings,
    });
    // renderOrder does not propagate from a Group to its children,
    // so stamp it on the LineSegments themselves: transparent pass,
    // after 'behind' reference planes, below ordinary object edges
    // (RENDER_ORDER.modelEdges) so grid-aligned edges draw over it.
    grid.traverse((child) => { child.renderOrder = RENDER_ORDER.grid; });
    this.gridGroup.add(grid);
    this.gridState = { kind: 'ortho', state: next, settingsKey };
    this.requestRender();
  }

  // Perspective floor grid (XZ at y = 0, floor-grid.js). With
  // Spotlight Grid on, only the feathered disc around the
  // selection draws — nothing selected, no grid. Ortho panes are
  // unaffected by spotlight; their grid is the view-plane grid.
  rebuildFloorGrid() {
    const { cell } = this.store.grid;
    const spec = floorGridSpec({
      cell,
      spotlight: this.store.spotlightGrid,
      spotlightSize: this.store.gridSettings.spotlightSize,
      bounds: this.store.spotlightGrid
        ? selectionBoundsWorld(this.store.scene, this.store.selection)
        : null,
      orbitTarget: this.rig.orbitTarget.toArray(),
      orbitRadius: this.rig.orbitRadius,
    });
    if (!spec) {
      this.clearGrid();
      this.requestRender();
      return;
    }
    const key = JSON.stringify([spec, cell, this.store.gridSettings]);
    if (this.gridState?.kind === 'floor' && this.gridState.key === key) {
      this.requestRender();
      return;
    }
    this.clearGrid();
    const grid = buildFloorGrid(spec, cell, this.store.gridSettings);
    grid.traverse((child) => { child.renderOrder = RENDER_ORDER.grid; });
    this.gridGroup.add(grid);
    this.gridState = { kind: 'floor', key };
    this.requestRender();
  }


  // A node's mesh transformed into world space (for CSG).
  worldMesh(id) {
    const node = this.store.scene.nodes[id];
    const matrix = worldMatrix(this.store.scene, id);
    return {
      vertices: node.mesh.vertices.map((v) => transformPoint(matrix, v)),
      faces: node.mesh.faces,
      faceMaterials: node.mesh.faces.map(
        (_, index) => node.mesh.faceMaterials?.[index] ?? null,
      ),
      faceTextures: normalizeFaceTextures(node.mesh),
    };
  }

  // Rendered-mode boolean result for a modified target:
  // (target ∩ Intersection volumes) − mask volumes, built in world
  // space (added at the model root, not under the node's own
  // transform). Cached on the exact world geometry so selection/
  // mode changes don't recompute the CSG; moving anything changes
  // the key and recomputes live.
  buildMaskedObject(id, maskIds, selected, {
    visibilityGhost = false, intersectionSets = [],
  } = {}) {
    const node = this.store.scene.nodes[id];
    const target = this.worldMesh(id);
    const masks = maskIds.map((maskId) => this.worldMesh(maskId));
    // One set per Intersection modifier: a group volume's
    // descendant meshes form a union set, separate modifiers
    // narrow (booleanMeshes array-entry semantics).
    const intersections = intersectionSets
      .map((set) => set.map((volumeId) => this.worldMesh(volumeId)));
    const key = JSON.stringify([target, intersections, masks]);
    let result = this.csgCache.get(key);
    if (!result) {
      result = booleanMeshes(target, { intersections, masks });
      if (this.csgCache.size > 40) this.csgCache.clear();
      this.csgCache.set(key, result);
    }
    const group = new THREE.Group();
    if (!result.triangles.length) return group; // nothing remains
    // Group cut triangles by material like ordinary objects;
    // cavity surface (materialId null, faceIndex -1) renders as
    // the target's default material.
    const byMaterial = new Map();
    for (const triangle of result.triangles) {
      const materialId = triangle.materialId ?? node.materialId ?? null;
      if (!byMaterial.has(materialId)) byMaterial.set(materialId, []);
      byMaterial.get(materialId).push(triangle);
    }
    const positions = [];
    const normals = [];
    const uvs = [];
    const triangleFaceIds = [];
    const materialIds = [];
    const geometry = new THREE.BufferGeometry();
    for (const [materialId, triangles] of byMaterial) {
      const start = triangleFaceIds.length * 3;
      const texture = materialId
        ? this.store.scene.materials[materialId]?.texture ?? null : null;
      for (const triangle of triangles) {
        for (const point of triangle.points) {
          positions.push(...point);
          normals.push(...triangle.normal);
          // Boolean result is already world-space; the source
          // face's transform rides the CSG triangles (csg.js).
          uvs.push(...faceTextureUV(
            point, triangle.normal, texture, triangle.faceTexture,
          ));
        }
        triangleFaceIds.push(triangle.faceIndex);
      }
      geometry.addGroup(
        start, triangleFaceIds.length * 3 - start, materialIds.length,
      );
      materialIds.push(materialId);
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.userData.triangleFaceIds = triangleFaceIds;
    geometry.userData.materialIds = materialIds;
    const mesh = new THREE.Mesh(
      geometry,
      this.materialsFor(node, selected, { materialIds, visibilityGhost }).face,
    );
    mesh.userData.nodeId = id;
    if (visibilityGhost) mesh.renderOrder = RENDER_ORDER.visibilityGhostFace;
    // Locked targets draw cut but never pick/occlude: clicks
    // pass through to whatever is behind (locking.js).
    else if (!effectiveLocked(this.store.scene, id)) {
      this.pickMeshes.push(mesh);
    }
    group.add(mesh);
    if (result.edges.length) {
      const edgePositions = [];
      for (const [a, b] of result.edges) edgePositions.push(...a, ...b);
      const edgeGeometry = new THREE.BufferGeometry();
      edgeGeometry.setAttribute(
        'position', new THREE.Float32BufferAttribute(edgePositions, 3),
      );
      const cutEdges = new THREE.LineSegments(
        edgeGeometry,
        visibilityGhost
          ? this.materialsFor(node, selected, { visibilityGhost }).edge
          : new THREE.LineBasicMaterial({
            color: objectEdgeColor({
              selected, mode: this.store.mode, renderMode: this.renderMode,
            }),
            transparent: true, // renderOrder layering above the grid
          }),
      );
      cutEdges.renderOrder = visibilityGhost
        ? RENDER_ORDER.visibilityGhostEdges
        : RENDER_ORDER.modelEdges;
      group.add(cutEdges);
    }
    return group;
  }

  // Objects whose vertices/edges can be picked in this pane. In a
  // Rendered pane a pure mask is not drawn, so it is not pickable
  // there either (position it in a Solids/Wireframe pane or outliner);
  // a mask that is itself masked is drawn cut, so it stays pickable.
  // Display visibility under isolation: isolated nodes show On
  // (stored Ghost/Off untouched, restored on exit); everything
  // else vanishes. Without isolation this is effectiveVisibility.
  displayVisibility(id) {
    const { scene, isolation } = this.store;
    return isolationDisplayVisibility(
      scene, isolation, id, effectiveVisibility(scene, id),
    );
  }

  pickableObjectIds() {
    const { scene, isolation } = this.store;
    const isolated = isolation ? isolatedNodeIds(scene, isolation) : null;
    // Only effectively-On, unlocked objects are viewport-
    // pickable: Ghost/Off and locked pass clicks through and
    // never occlude (they are also kept out of pickMeshes, so
    // raycasts can't hit them at all).
    // Isolation narrows the set to the isolated subtrees (shown
    // On); an isolated pure mask whose target is outside the set
    // stays pickable in Rendered panes — it is the focused item.
    return this.objectIds().filter((id) => (
      this.displayVisibility(id) === 'on'
      && !effectiveLocked(scene, id)
      && !(
        this.renderMode === 'rendered'
        && isBooleanModifier(scene, id)
        && !masksApplyingTo(scene, id)
          .filter((maskId) => !isolated || isolated.has(maskId)).length
        && !intersectionsApplyingTo(scene, id)
          .filter((volumeId) => !isolated || isolated.has(volumeId)).length
        && !(isolated && !isolated.has(booleanModifierTarget(scene, id)))
      )
    ));
  }

  // Vertex mode edits only the active objects (the selection, groups
  // expanded): their dots are drawn and their vertices pickable.
  // Other objects' vertices — coincident corners included — are
  // neither shown nor grabbable until the object is selected.
  // Intersected with pickableObjectIds so an undrawn pure mask in a
  // Rendered pane stays uneditable there, as before.
  activeVertexObjectIds() {
    const pickable = new Set(this.pickableObjectIds());
    return activeVertexObjectIds(this.store.scene, this.store.selection)
      .filter((id) => pickable.has(id));
  }

  // Cached texture per image data URL (rebuilds happen on every
  // change; re-decoding the image each time would flicker). Textures
  // whose image left the scene are disposed in rebuild().
  textureFor(image) {
    let texture = this.textureCache.get(image);
    if (!texture) {
      texture = new THREE.TextureLoader().load(image, () => this.requestRender());
      texture.colorSpace = THREE.SRGBColorSpace;
      // Face textures tile (world-space UVs run past 0..1);
      // reference planes sample inside 0..1, so repeat is safe
      // for both users of the cache.
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = 4;
      this.textureCache.set(image, texture);
    }
    return texture;
  }

  // Procedural bump heightfield as a tiling DataTexture, cached
  // per preset+scale (scale rides the texture repeat, so two
  // materials sharing a preset at different scales need separate
  // textures). Linear (no colour space): it is height, not colour.
  bumpTextureFor(bump) {
    const key = `${bump.preset}|${bump.scale}`;
    let texture = this.bumpCache.get(key);
    if (!texture) {
      const heights = generateBumpHeightfield(bump.preset);
      const data = new Uint8Array(BUMP_TEXTURE_SIZE * BUMP_TEXTURE_SIZE * 4);
      for (let i = 0; i < heights.length; i += 1) {
        data[i * 4] = heights[i];
        data[i * 4 + 1] = heights[i];
        data[i * 4 + 2] = heights[i];
        data[i * 4 + 3] = 255;
      }
      texture = new THREE.DataTexture(
        data, BUMP_TEXTURE_SIZE, BUMP_TEXTURE_SIZE,
      );
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(bump.scale, bump.scale);
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.anisotropy = 4;
      texture.needsUpdate = true;
      this.bumpCache.set(key, texture);
    }
    return texture;
  }

  // One reference plane: unlit textured quad + border (accent when
  // selected, faint otherwise so a white image still shows its extent).
  // Flip is baked into the geometry UVs, not the shared texture, so
  // two planes sharing an image can flip independently.
  buildReference(node, selected, { visibilityGhost = false } = {}) {
    const group = new THREE.Group();
    // Baked plane transform (Apply Transforms): the quad may sit
    // offset/rotated inside its node; picking uses the mesh's
    // world matrix, so it follows automatically.
    group.position.set(...(node.bakedPosition ?? [0, 0, 0]));
    group.rotation.set(
      ...(node.bakedRotationDeg ?? [0, 0, 0]).map((d) => d * Math.PI / 180),
    );
    const display = referenceDisplaySize(node);
    const height = display.height;
    const geometry = new THREE.PlaneGeometry(display.width, height);
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i += 1) {
      const [u, v] = referenceUV(node, uv.getX(i), uv.getY(i));
      uv.setXY(i, u, v);
    }
    const depth = node.depth;
    const ghostCfg = this.store.ghostSettings;
    // 'behind' must truly sit under grid + model (see file header):
    // full opacity renders in the opaque pass before the boxes;
    // below full opacity it depth-tests against the model's depth.
    const behindOpaque = depth === 'behind' && node.opacity >= 1;
    // Ghost plane: image tinted to the ghost colour at ghost
    // opacity (multiplied by its own), depth-tested and never
    // depth-writing whatever its depth setting, clicks pass
    // through. Outline-only hides the image, border remains.
    const ghostFill = visibilityGhost && !ghostCfg.outlineOnly
      && ghostCfg.opacity > 0;
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      map: node.image ? this.textureFor(node.image) : null,
      color: visibilityGhost
        ? ghostCfg.color
        : (node.image ? 0xffffff : 0x59637a),
      transparent: visibilityGhost ? true : !behindOpaque,
      // Opaque-pass Behind planes still cut out fully transparent
      // PNG pixels instead of showing their RGB.
      alphaTest: !visibilityGhost && behindOpaque ? 0.01 : 0,
      opacity: visibilityGhost
        ? (ghostFill ? node.opacity * ghostCfg.opacity : 0)
        : node.opacity,
      visible: !visibilityGhost || ghostFill,
      side: node.side === 'both' ? THREE.DoubleSide : THREE.FrontSide,
      depthTest: visibilityGhost
        ? true
        : (depth === 'normal' || (depth === 'behind' && !behindOpaque)),
      // 'normal' planes write depth so object edges (drawn later,
      // above the grid) still hide behind a plane in front of them.
      depthWrite: !visibilityGhost && depth === 'normal',
      toneMapped: false, // blueprint colours stay true
    }));
    mesh.renderOrder = visibilityGhost
      ? RENDER_ORDER.visibilityGhostFace
      : depth === 'behind'
        ? RENDER_ORDER.behindReference
        : depth === 'front'
          ? RENDER_ORDER.frontReference
          : RENDER_ORDER.normalReference;
    mesh.position.set(display.offsetX, display.offsetY, 0);
    mesh.userData.nodeId = node.id;
    if (isReferencePickable(node, {
      mode: this.store.mode,
      // An isolated reference shows/picks in Perspective too,
      // even when it opted out of perspective panes generally.
      perspective: !this.rig.isOrtho && !this.store.isolation,
      visibility: this.displayVisibility(node.id),
      locked: effectiveLocked(this.store.scene, node.id),
    })) {
      this.referencePickMeshes.push(mesh);
    }
    const w = display.width / 2;
    const h = height / 2;
    const borderGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(display.offsetX - w, display.offsetY - h, 0),
      new THREE.Vector3(display.offsetX + w, display.offsetY - h, 0),
      new THREE.Vector3(display.offsetX + w, display.offsetY + h, 0),
      new THREE.Vector3(display.offsetX - w, display.offsetY + h, 0),
    ]);
    const border = new THREE.LineLoop(borderGeometry, new THREE.LineBasicMaterial({
      color: visibilityGhost
        ? ghostCfg.color
        : (selected ? ACCENT : '#59637a'),
      transparent: true,
      opacity: visibilityGhost
        ? ghostCfg.edgeOpacity
        : (selected ? 1 : 0.55),
      // 'behind'/'normal' borders depth-test so they don't overlay
      // the model; only a 'front' (tracing) border draws over it.
      // Ghost borders always depth-test.
      depthTest: visibilityGhost ? true : depth !== 'front',
      depthWrite: false,
    }));
    border.renderOrder = mesh.renderOrder + 0.5;
    group.add(mesh, border);
    return group;
  }

  // One human scale figure: billboard silhouette sprite standing
  // on its world feet point (built at the model root, like masked
  // results, so parent rotation never tilts it — the sprite
  // contains world +Y and faces this pane's camera, DOOM-style).
  // Wireframe: outline + arm lines only. Solids/Rendered: solid
  // fill with a distinct bright border (accent when selected).
  // Top/Bottom: the sprite would project to a sliver, so a flat
  // plan drawing (shoulders/head/feet) marks the spot instead
  // (updateFigureBillboards
  // swaps them per camera). Ghost visibility: faint ghost fill/
  // outline, clicks pass through.
  buildFigure(node, selected, { visibilityGhost = false } = {}) {
    const feet = worldPosition(this.store.scene, node.id);
    const group = new THREE.Group();
    group.position.set(...feet);
    const sprite = new THREE.Group();
    const outline = figureOutlineMetres(node);
    const ghostCfg = this.store.ghostSettings;
    const wireframe = this.renderMode === 'wireframe';
    const fillColor = visibilityGhost
      ? ghostCfg.color
      : figureVariant(node) === 'child' ? '#3f7d74' : '#46617f';
    const fill = new THREE.Color(fillColor);
    if (selected && !visibilityGhost) fill.lerp(new THREE.Color('#ffffff'), 0.22);
    const positions = [];
    for (const triangle of triangulatePolygon(
      outline.map(([x, y]) => [x, y, 0]),
    )) {
      for (const index of triangle) {
        positions.push(outline[index][0], outline[index][1], 0);
      }
    }
    const fillGeometry = new THREE.BufferGeometry();
    fillGeometry.setAttribute(
      'position', new THREE.Float32BufferAttribute(positions, 3),
    );
    const ghostFill = visibilityGhost && !wireframe
      && !ghostCfg.outlineOnly && ghostCfg.opacity > 0;
    const fillMesh = new THREE.Mesh(fillGeometry, new THREE.MeshBasicMaterial({
      color: fill,
      // Wireframe keeps the mesh for picking with an invisible
      // material, like object faces there.
      visible: !wireframe && (!visibilityGhost || ghostFill),
      transparent: visibilityGhost,
      opacity: visibilityGhost ? (ghostFill ? ghostCfg.opacity : 0) : 1,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: !visibilityGhost && !wireframe,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }));
    fillMesh.userData.nodeId = node.id;
    fillMesh.userData.figurePart = 'sprite';
    const borderColor = visibilityGhost
      ? ghostCfg.color
      : selected ? ACCENT : wireframe ? '#aebadd' : '#e8f1ff';
    const borderMaterial = new THREE.LineBasicMaterial({
      color: borderColor,
      transparent: true,
      opacity: visibilityGhost ? ghostCfg.edgeOpacity : 1,
      depthTest: true,
      depthWrite: false,
    });
    const border = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        outline.map(([x, y]) => new THREE.Vector3(x, y, 0)),
      ),
      borderMaterial,
    );
    border.renderOrder = RENDER_ORDER.modelEdges + 0.5;
    const detailPositions = [];
    for (const line of figureDetailLinesMetres(node)) {
      for (let i = 0; i + 1 < line.length; i += 1) {
        detailPositions.push(
          new THREE.Vector3(line[i][0], line[i][1], 0),
          new THREE.Vector3(line[i + 1][0], line[i + 1][1], 0),
        );
      }
    }
    const detail = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(detailPositions),
      borderMaterial,
    );
    detail.renderOrder = border.renderOrder;
    sprite.add(fillMesh, border, detail);

    // Plan representation for Top/Bottom (camera overhead or
    // underneath): shoulders ellipse, centred head circle and
    // two feet marks (figurePlanParts), same fill/border
    // treatment as the sprite — outline only in Wireframe,
    // solid with distinct border otherwise, accent selected,
    // ghost when ghost. Rings draw depth-test-off so the head
    // and feet read from below as well as above (the fills are
    // double-sided); the shoulders disc is the pick target.
    const plan = new THREE.Group();
    const parts = figurePlanParts(node);
    const planRingMaterial = borderMaterial.clone();
    planRingMaterial.depthTest = false;
    let disc = null;
    const addPlanPart = (part, y, pickable = false) => {
      const mesh = new THREE.Mesh(
        new THREE.CircleGeometry(1, 40),
        fillMesh.material,
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.scale.set(part.radiusX, part.radiusZ, 1);
      mesh.position.set(part.center[0], y, part.center[1]);
      const ring = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(
          part.outline.map(([x, z]) => new THREE.Vector3(x, y + 0.002, z)),
        ),
        planRingMaterial,
      );
      ring.renderOrder = border.renderOrder;
      plan.add(mesh, ring);
      if (pickable) {
        mesh.userData.nodeId = node.id;
        mesh.userData.figurePart = 'plan';
        disc = mesh;
      }
    };
    for (const foot of parts.feet) addPlanPart(foot, 0.008);
    addPlanPart(parts.shoulders, 0.012, true);
    addPlanPart(parts.head, 0.016);
    plan.visible = false;

    group.add(sprite, plan);
    this.figureViews.set(node.id, { group, sprite, plan, feet });
    if (isFigurePickable(node, {
      mode: this.store.mode,
      visibility: this.displayVisibility(node.id),
      locked: effectiveLocked(this.store.scene, node.id),
    })) {
      this.figurePickMeshes.push(fillMesh, disc);
    }
    return group;
  }

  // Aim every figure sprite at this pane's camera (cylindrical
  // billboard: yaw only, never tilts). Overhead/underneath
  // cameras swap the sprite for its plan drawing. Called before
  // each render
  // and before figure picking/hover, so the geometry under the
  // cursor is the geometry on screen.
  updateFigureBillboards() {
    if (!this.figureViews.size) return;
    const camera = this.rig.camera.position.toArray();
    for (const entry of this.figureViews.values()) {
      const basis = figureBillboardBasis(entry.feet, camera);
      const topDown = this.rig.view === 'top' || basis.topDown;
      entry.sprite.rotation.y = basis.yaw;
      entry.sprite.visible = !topDown;
      entry.plan.visible = topDown;
      entry.topDown = topDown;
    }
    this.scene.updateMatrixWorld(true);
  }

  // Full rebuild from the model: node hierarchy, meshes, selection overlays.
  rebuild() {
    this.visibilityCache.clear(); // occluders may have moved
    for (const child of [...this.modelGroup.children]) disposeObject(child);
    this.modelGroup.clear();
    this.pickMeshes = [];
    this.referencePickMeshes = [];
    this.figurePickMeshes = [];
    this.figureViews.clear();
    // Dispose cached textures no longer referenced by the scene
    // (plane deleted / image replaced / scene imported).
    const liveImages = new Set([
      ...Object.values(this.store.scene.nodes)
        .filter((n) => n.kind === 'reference' && n.image)
        .map((n) => n.image),
      ...Object.values(this.store.scene.materials ?? {})
        .filter((material) => material.texture?.image)
        .map((material) => material.texture.image),
    ]);
    for (const [image, texture] of this.textureCache) {
      if (!liveImages.has(image)) {
        texture.dispose();
        this.textureCache.delete(image);
      }
    }
    const liveBumps = new Set(
      Object.values(this.store.scene.materials ?? {})
        .map((material) => normalizeMaterialBump(material.bump))
        .filter(Boolean)
        .map((bump) => `${bump.preset}|${bump.scale}`),
    );
    for (const [key, texture] of this.bumpCache) {
      if (!liveBumps.has(key)) {
        texture.dispose();
        this.bumpCache.delete(key);
      }
    }
    const { scene, isolation } = this.store;
    const isolated = isolation ? isolatedNodeIds(scene, isolation) : null;
    const maskedObjects = []; // world-space CSG results, added at root
    const figureObjects = []; // world-space billboards, added at root
    const buildNode = (id) => {
      const node = scene.nodes[id];
      const object = new THREE.Group();
      object.position.set(...node.position);
      object.rotation.set(...node.rotationDeg.map((d) => d * Math.PI / 180));
      // Effective tri-state visibility (own + ancestors, most
      // restrictive wins). Off: not drawn, not pickable. Ghost:
      // faint outline/fill, kept out of pickMeshes so clicks pass
      // through and it never occludes. Mask cutting is display-
      // independent: a Ghost/Off mask still cuts its target in
      // Rendered panes, and a Ghost target shows its cut result
      // ghosted. Isolation overrides display: isolated leaves
      // show On, everything else vanishes; group traversal still
      // walks ancestors so an isolated child keeps its transform.
      // External masks do not cut an isolated target (they have
      // vanished); an isolated mask whose target is outside the
      // set draws as a normal focused object.
      const visibility = isolated
        ? (isolated.has(id) ? 'on' : 'off')
        : effectiveVisibility(scene, id);
      const applyingMasks = masksApplyingTo(scene, id)
        .filter((maskId) => !isolated || isolated.has(maskId));
      const applyingIntersections = intersectionSetsApplyingTo(scene, id)
        .map((set) => set.filter(
          (volumeId) => !isolated || isolated.has(volumeId),
        ))
        .filter((set) => set.length);
      if (node.kind === 'group') {
        node.children.forEach((child) => object.add(buildNode(child)));
      } else if (visibility === 'off') {
        // Not rendered, not pickable.
      } else if (node.kind === 'figure') {
        figureObjects.push(this.buildFigure(
          node, this.store.isInSelection(id),
          { visibilityGhost: visibility === 'ghost' },
        ));
      } else if (node.kind === 'reference') {
        // Shown in every render mode; hidden when Off, or in
        // perspective panes the plane opts out of (isolation
        // overrides the opt-out for the focused plane).
        if (this.rig.isOrtho || node.showInPerspective || isolated) {
          object.add(this.buildReference(
            node, this.store.isInSelection(id),
            { visibilityGhost: visibility === 'ghost' },
          ));
        }
      } else if (this.renderMode === 'rendered'
        && (applyingMasks.length || applyingIntersections.length)) {
        // Modified target: draw the boolean result (world, root).
        maskedObjects.push(this.buildMaskedObject(
          id, applyingMasks, this.store.isInSelection(id),
          {
            visibilityGhost: visibility === 'ghost',
            intersectionSets: applyingIntersections,
          },
        ));
      } else if (visibility === 'on'
        && this.renderMode === 'rendered' && isBooleanModifier(scene, id)
        && !(isolated && !isolated.has(booleanModifierTarget(scene, id)))) {
        // Pure modifier: not drawn (nor pickable) in Rendered panes.
        // A Ghost modifier falls through and draws its faint outline.
      } else {
        const selected = this.store.isInSelection(id);
        const visibilityGhost = visibility === 'ghost';
        const ghost = !visibilityGhost && isBooleanModifier(scene, id)
          && !(isolated && !isolated.has(booleanModifierTarget(scene, id)));
        const ghostTint = isIntersection(scene, id)
          ? INTERSECTION_TINT : MASK_TINT;
        const geometry = buildFaceGeometry(
          scene, node, worldMatrix(scene, id),
        );
        const materials = this.materialsFor(node, selected, {
          ghost, ghostTint, visibilityGhost,
          materialIds: geometry.userData.materialIds,
        });
        const mesh = new THREE.Mesh(geometry, materials.face);
        mesh.userData.nodeId = id;
        if (visibilityGhost) {
          mesh.renderOrder = RENDER_ORDER.visibilityGhostFace;
        } else {
          if (ghost && this.renderMode === 'solids') {
            mesh.renderOrder = RENDER_ORDER.ghostFace;
          }
          // Locked objects render normally but stay out of the
          // pick/occlusion set — clicks pass through them.
          if (!effectiveLocked(scene, id)) this.pickMeshes.push(mesh);
        }
        const edges = new THREE.LineSegments(
          buildEdgeGeometry(node.mesh),
          materials.edge,
        );
        edges.renderOrder = visibilityGhost
          ? RENDER_ORDER.visibilityGhostEdges
          : ghost && this.renderMode === 'solids'
            ? RENDER_ORDER.ghostEdges
            : RENDER_ORDER.modelEdges;
        object.add(mesh, edges);
      }
      return object;
    };
    scene.roots.forEach((id) => this.modelGroup.add(buildNode(id)));
    maskedObjects.forEach((object) => this.modelGroup.add(object));
    figureObjects.forEach((object) => this.modelGroup.add(object));
    // Picking raycasts against matrixWorld; don't wait for the next render
    // frame to compute it or a fast click can miss freshly rebuilt meshes.
    this.scene.updateMatrixWorld(true);
    this.rebuildOverlay();
    this.rebuildGrid();
    this.requestRender();
  }

  setHover(hover) {
    this.hover = hover;
    this.rebuildOverlay();
    this.requestRender();
  }

  setGizmoHover(handleId) {
    if (handleId === this.gizmoHover) return;
    this.gizmoHover = handleId;
    this.rebuildOverlay();
    this.requestRender();
  }

  setGizmoActive(handleId) {
    if (handleId === this.gizmoActive) return;
    this.gizmoActive = handleId;
    this.rebuildOverlay();
    this.requestRender();
  }

  setFaceArrowHover(hover) {
    if (hover === this.faceArrowHover) return;
    this.faceArrowHover = hover;
    this.rebuildOverlay();
    this.requestRender();
  }

  // Face-arrow layout: centroid + average normal from the store,
  // screen-constant length (~72px) in ortho/perspective. The
  // returned `normal` stays the store's plain [x, y, z] array for
  // the controller's drag math; `normalVector` is the Three.js
  // copy for drawing. (Spreading info then overwriting `normal`
  // with the Vector3 once fed a Vector3 into rayAxisParam, which
  // produced NaN and made every arrow drag silently dead.)
  faceArrowLayout() {
    const info = this.store.faceArrowInfo();
    if (!info) return null;
    const centre = toVector3(info.centroid);
    const normalVector = toVector3(info.normal).normalize();
    const tipPx = 72;
    const size = this.rig.isOrtho
      ? this.rig.metresPerPixel(this.height) * tipPx
      : (2 * centre.distanceTo(this.rig.camera.position)
        * Math.tan(this.rig.perspCamera.fov * Math.PI / 360)
        * tipPx) / this.height;
    if (!(size > 0) || !Number.isFinite(size)) return null;
    const base = centre.clone().addScaledVector(normalVector, size * 0.12);
    const tip = centre.clone().addScaledVector(normalVector, size);
    const screenCentre = this.project(centre);
    const screenBase = this.project(base);
    const screenTip = this.project(tip);
    if (screenCentre.behind || screenBase.behind || screenTip.behind) {
      return null;
    }
    return {
      ...info,
      centre,
      normal: [...info.normal],
      normalVector,
      size,
      metresPerPixel: size / tipPx,
      base,
      tip,
      screenCentre,
      screenBase,
      screenTip,
    };
  }

  // Arrow under a pane pixel (gizmo.js pickFaceArrow: shaft/hub
  // 14px, tip 18px). A normal pointing at the camera projects to
  // a dot — the hub/tip circles still pick it, and the controller
  // drives that drag from vertical screen travel.
  pickFaceArrow(px, py) {
    const layout = this.faceArrowLayout();
    if (!layout) return null;
    return pickFaceArrowAt(
      layout.screenCentre, layout.screenBase, layout.screenTip, px, py,
    ) ? layout : null;
  }

  // Accent arrow along the face normal (average for multi-face),
  // depth-test off like the gizmo; yellow on hover/drag. Dragging
  // it translates the selected face(s) along the normal.
  drawFaceArrow() {
    const layout = this.faceArrowLayout();
    if (!layout) return;
    const hot = this.faceArrowHover || Boolean(this.store.faceArrowDrag);
    const color = hot ? '#ffd94d' : '#ffb454';
    const shaft = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([layout.base, layout.tip]),
      new THREE.LineBasicMaterial({
        color, transparent: true, opacity: 1,
        depthTest: false, depthWrite: false,
      }),
    );
    shaft.renderOrder = RENDER_ORDER.gizmo;
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(layout.size * 0.11, layout.size * 0.3, 20),
      new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 1,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    cone.position.copy(layout.tip);
    cone.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0), layout.normalVector,
    );
    cone.renderOrder = RENDER_ORDER.gizmo;
    const hub = new THREE.Mesh(
      new THREE.SphereGeometry(layout.size * 0.07, 16, 12),
      cone.material,
    );
    hub.position.copy(layout.centre);
    hub.renderOrder = RENDER_ORDER.gizmo;
    this.overlayGroup.add(shaft, cone, hub);
  }

  // Gizmo layout in this pane: centroid, screen-constant world
  // size (axis tip ≈88px from the centroid in ortho and
  // perspective alike), and each handle's world + screen points.
  // Null when no gizmo tool is active or nothing is selectable.
  // Is any part of the current selection display-visible in
  // this pane (On and not isolated out; a reference plane also
  // honours its Show in Perspective opt-out)? The gizmo follows
  // the object: visible exactly when the object is.
  selectionDisplayVisible() {
    const { scene, selection } = this.store;
    const roots = selection.elements.length
      ? [...new Set(selection.elements.map((el) => el.nodeId))]
      : selection.nodes;
    const ids = roots.flatMap((id) => [id, ...descendantsOf(scene, id)]);
    return ids.some((id) => {
      const node = scene.nodes[id];
      if (!node || node.kind === 'group') return false;
      if (this.displayVisibility(id) !== 'on') return false;
      if (node.kind === 'reference' && !this.rig.isOrtho
        && !node.showInPerspective && !this.store.isolation) return false;
      return true;
    });
  }

  // Projected points of the selection (object vertices,
  // reference corners, group origins as fallback) for the
  // gizmo viewport-visibility decision.
  selectionScreenPoints() {
    const { scene, selection } = this.store;
    const roots = selection.elements.length
      ? [...new Set(selection.elements.map((el) => el.nodeId))]
      : selection.nodes;
    const points = [];
    for (const rootId of roots) {
      let found = false;
      for (const id of [rootId, ...descendantsOf(scene, rootId)]) {
        const node = scene.nodes[id];
        if (!node) continue;
        const matrix = new THREE.Matrix4()
          .fromArray(worldMatrix(scene, id));
        if (node.kind === 'object') {
          found = true;
          for (const v of node.mesh.vertices) {
            points.push(this.project(toVector3(v).applyMatrix4(matrix)));
          }
        } else if (node.kind === 'figure') {
          found = true;
          const feet = worldPosition(scene, id);
          const halfWidth = figureWidth(node) / 2;
          for (const point of [
            feet,
            [feet[0], feet[1] + node.height, feet[2]],
            [feet[0] - halfWidth, feet[1], feet[2]],
            [feet[0] + halfWidth, feet[1], feet[2]],
            [feet[0], feet[1], feet[2] - halfWidth],
            [feet[0], feet[1], feet[2] + halfWidth],
          ]) points.push(this.project(toVector3(point)));
        } else if (node.kind === 'reference') {
          found = true;
          for (const corner of referenceCorners(node)) {
            points.push(
              this.project(toVector3(corner).applyMatrix4(matrix)),
            );
          }
        }
      }
      if (!found && scene.nodes[rootId]) {
        points.push(this.project(toVector3(worldPosition(scene, rootId))));
      }
    }
    return points;
  }

  gizmoLayout() {
    if (this.store.walkthroughActive) return null;
    const centroid = this.store.gizmoCentroid();
    if (!centroid) return null;
    if (!this.selectionDisplayVisible()) return null;
    const trueCentre = toVector3(centroid);
    const visibility = gizmoViewportVisibility({
      centroidScreen: this.project(trueCentre),
      selectionScreenPoints: this.selectionScreenPoints(),
      width: this.width,
      height: this.height,
    });
    if (!visibility.visible) return null;
    // Drawn centre: the true centroid, clamped into the pane
    // when the centroid is off-screen/behind but part of the
    // object is in view (gizmo.js). Unproject the clamped pixel
    // at the centroid's depth (or a visible point's depth when
    // the centroid is behind) so handles stay screen-constant.
    // Drag math keeps using the true centroid (layout.centroid).
    const unprojectPixel = (pixel) => {
      const ndc = trueCentre.clone().project(this.rig.camera);
      const depth = ndc.z > 1 ? 0.5 : Math.max(-1, Math.min(1, ndc.z));
      return new THREE.Vector3(
        (pixel.x / this.width) * 2 - 1,
        1 - (pixel.y / this.height) * 2,
        depth,
      ).unproject(this.rig.camera);
    };
    let centre = visibility.clamped
      ? unprojectPixel(visibility.centre)
      : trueCentre;
    const tipPx = 88;
    let size = this.rig.isOrtho
      ? this.rig.metresPerPixel(this.height) * tipPx
      : (2 * centre.distanceTo(this.rig.camera.position)
        * Math.tan(this.rig.perspCamera.fov * Math.PI / 360)
        * tipPx) / this.height;
    if (!(size > 0) || !Number.isFinite(size)) return null;
    // Build handles at the current centre/size, then fit the
    // WHOLE gizmo — every axis tip included — inside the pane
    // (gizmo.js fitGizmoToViewport): the centre clamp alone let
    // arrow tips spill off-screen when zoomed in near an edge.
    // Padding covers the cone past the tip point. Two passes
    // settle perspective projection drift after a shift.
    let handles = [];
    let fitted = false;
    for (let pass = 0; pass < 2; pass += 1) {
      const toWorld = (unit) => centre.clone()
        .add(toVector3(unit).multiplyScalar(size));
      // A handle reaching behind the camera drops out on its
      // own; it no longer takes the whole gizmo with it.
      handles = gizmoHandles(this.store.gizmoMode).map((handle) => {
        const worldPoints = handle.points.map(toWorld);
        const worldTip = handle.tip ? toWorld(handle.tip) : null;
        return {
          handle,
          worldPoints,
          worldTip,
          points: worldPoints.map((point) => this.project(point)),
          tip: worldTip ? this.project(worldTip) : null,
        };
      }).filter(({ points, tip }) => (
        points.every((p) => !p.behind) && (!tip || !tip.behind)
      ));
      if (!handles.length) return null;
      const centreScreen = this.project(centre);
      if (centreScreen.behind) break;
      const offsets = handles.flatMap(({ points, tip }) => (
        [...points, ...(tip ? [tip] : [])]
          .map((p) => ({ x: p.x - centreScreen.x, y: p.y - centreScreen.y }))
      ));
      const fit = fitGizmoToViewport({
        centre: centreScreen,
        offsets,
        width: this.width,
        height: this.height,
      });
      if (!fit.shifted && fit.scale === 1) break;
      fitted = true;
      size *= fit.scale;
      if (fit.shifted) centre = unprojectPixel(fit.centre);
    }
    return {
      centroid,
      centre,
      size,
      handles,
      clamped: visibility.clamped || fitted,
    };
  }

  // Gizmo handle under a pane pixel, or null. Handles take
  // picking precedence over elements (controller checks first).
  pickGizmoHandle(px, py) {
    const layout = this.gizmoLayout();
    if (!layout) return null;
    return pickGizmoHandle(layout.handles, px, py);
  }

  // Draw the transform gizmo into the overlay: axis arrows (Move),
  // axis rings (Rotate), axis cube tips (Scale), plane squares and
  // a centre handle. Depth test off — always on top, traditional
  // manipulator style; hovered/dragged handle turns yellow.
  drawGizmo() {
    const layout = this.gizmoLayout();
    if (!layout) return;
    const { centre, size } = layout;
    const mode = this.store.gizmoMode;
    for (const { handle, worldPoints, worldTip } of layout.handles) {
      const hot = handle.id === this.gizmoHover
        || handle.id === this.gizmoActive;
      const color = hot ? '#ffd94d' : handle.color;
      const lineMaterial = () => new THREE.LineBasicMaterial({
        color, transparent: true, opacity: hot ? 1 : 0.9,
        depthTest: false, depthWrite: false,
      });
      const solidMaterial = (opacity = 1) => new THREE.MeshBasicMaterial({
        color, transparent: true, opacity,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      });
      const add = (object) => {
        object.renderOrder = RENDER_ORDER.gizmo;
        // Depth test is already off; frustum culling must not
        // drop a handle whose bounds straddle the pane edge.
        object.frustumCulled = false;
        this.overlayGroup.add(object);
      };
      if (handle.kind === 'plane') {
        const positions = [];
        const corners = worldPoints.map((point) => [point.x, point.y, point.z]);
        for (const triangle of triangulatePolygon(corners)) {
          for (const i of triangle) positions.push(...corners[i]);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          'position', new THREE.Float32BufferAttribute(positions, 3),
        );
        add(new THREE.Mesh(geometry, solidMaterial(hot ? 0.55 : 0.28)));
        add(new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(worldPoints),
          lineMaterial(),
        ));
      } else if (handle.kind === 'center') {
        const geometry = mode === 'scale'
          ? new THREE.BoxGeometry(size * 0.15, size * 0.15, size * 0.15)
          : new THREE.SphereGeometry(size * 0.085, 20, 14);
        const centreMesh = new THREE.Mesh(geometry, solidMaterial());
        centreMesh.position.copy(centre);
        add(centreMesh);
      } else {
        add(new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(
            worldTip ? [...worldPoints, worldTip] : worldPoints,
          ),
          lineMaterial(),
        ));
        if (worldTip) {
          const dir = toVector3(handle.tip).normalize();
          const tipMesh = mode === 'scale'
            ? new THREE.Mesh(
              new THREE.BoxGeometry(size * 0.16, size * 0.16, size * 0.16),
              solidMaterial(),
            )
            : new THREE.Mesh(
              new THREE.ConeGeometry(size * 0.09, size * 0.26, 20),
              solidMaterial(),
            );
          tipMesh.position.copy(worldTip);
          if (mode !== 'scale') {
            tipMesh.quaternion.setFromUnitVectors(
              new THREE.Vector3(0, 1, 0), dir,
            );
          }
          add(tipMesh);
        }
      }
    }
  }

  // Vertices / highlighted edge / highlighted face, in world space.
  rebuildOverlay() {
    for (const child of [...this.overlayGroup.children]) disposeObject(child);
    this.overlayGroup.clear();
    const { scene, selection, mode } = this.store;
    const worldVerts = (nodeId) => {
      const m = worldMatrix(scene, nodeId);
      const matrix = new THREE.Matrix4().fromArray(m);
      return scene.nodes[nodeId].mesh.vertices
        .map((v) => toVector3(v).applyMatrix4(matrix));
    };
    const objectIds = this.pickableObjectIds();

    // Face-normal arrows (toolbar checkbox), derived fresh from the
    // model so they track moves/rotations/edits live. Drawn for the
    // objects visible in this pane: pickableObjectIds already drops
    // pure masks in Rendered panes (hidden there) while keeping the
    // ghosted masks of Solids/Wireframe and mask-cut targets (whose
    // underlying mesh normals are shown, not the cut surface's).
    // No depth test, so inward-pointing arrows inside a solid — the
    // inverted-winding tell — stay visible.
    if (this.store.showNormals) {
      const positions = normalLinePositions(scene, objectIds);
      if (positions.length) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          'position', new THREE.Float32BufferAttribute(positions, 3),
        );
        const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
          color: NORMAL_COLOR, transparent: true, opacity: 0.9, depthTest: false,
        }));
        lines.renderOrder = RENDER_ORDER.normals;
        this.overlayGroup.add(lines);
      }
    }

    // Element overlays follow highlight.js: hover is pale,
    // selected is strong accent plus a marker (ringed vertex dot,
    // edge endpoint dots, face outline), selected+hover is the
    // selected treatment brightened. Multi-selected elements all
    // get the selected treatment.
    const selectedKeys = new Set(selection.elements.map(elementKey));
    const hoverKey = this.hover && this.hover.kind !== 'object'
      ? elementKey(this.hover) : null;
    const stateOf = (element) => elementVisualState(
      selectedKeys.has(elementKey(element)),
      hoverKey === elementKey(element),
    );

    // Ring texture for selected vertex dots: accent ring around a
    // filled centre, drawn once and shared. PointsMaterial size is
    // per-geometry, so dots are grouped by visual state below.
    const ringTexture = () => {
      if (this.ringTexture) return this.ringTexture;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext('2d');
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(32, 32, 26, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(32, 32, 13, 0, Math.PI * 2);
      ctx.fill();
      this.ringTexture = new THREE.CanvasTexture(canvas);
      return this.ringTexture;
    };
    const drawDots = (points, style, { depthTest = false } = {}) => {
      if (!points.length) return;
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      // Transparent + LessEqual + late renderOrder (highlight.js
      // overlayDepthSettings): dots sit exactly on model vertices,
      // so without this the transparent model edges drawn after an
      // opaque dot paint over its centre. depthTest is the
      // caller's occlusion choice (vertex dots draw through,
      // endpoint dots follow the edge rule).
      const material = new THREE.PointsMaterial({
        color: style.color,
        size: style.size,
        sizeAttenuation: false,
        transparent: true,
        depthWrite: false,
        depthFunc: THREE.LessEqualDepth,
        depthTest,
        ...(style.ring
          ? { map: ringTexture(), alphaTest: 0.1 }
          : {}),
      });
      const dots = new THREE.Points(geometry, material);
      dots.renderOrder = RENDER_ORDER.elementDots;
      this.overlayGroup.add(dots);
    };

    if (mode === 'vertex') {
      const byState = new Map();
      const activeIds = this.activeVertexObjectIds();
      // Dots only for the active objects (element owners after a
      // marquee); hover on another object never enters this loop.
      for (const nodeId of activeIds) {
        worldVerts(nodeId).forEach((point, index) => {
          // Solids/Rendered: occluded vertices get no dot — they
          // aren't pickable there either (picking.js). Wireframe
          // shows every dot, matching through-selection.
          if (!this.isPointVisible(point, nodeId)) return;
          const state = stateOf({ kind: 'vertex', nodeId, index });
          if (!byState.has(state)) byState.set(state, []);
          byState.get(state).push(point);
        });
      }
      for (const [state, points] of byState) {
        drawDots(points, elementStyle('vertex', state));
      }
      // Ctrl/Cmd drill hover can name a vertex of a non-active
      // (grouped) object; its dot isn't in the loop above, so
      // draw the single hover dot explicitly.
      if (this.hover?.kind === 'vertex'
        && !activeIds.includes(this.hover.nodeId)
        && objectIds.includes(this.hover.nodeId)) {
        const point = worldVerts(this.hover.nodeId)[this.hover.index];
        if (point) {
          drawDots([point], elementStyle('vertex', stateOf(this.hover)));
        }
      }
    }

    // Edge highlight is just the edge redrawn in the highlight
    // colour at the same 1px width as every other edge line, in
    // every pane (no world-space tubes — their apparent thickness
    // varied with zoom and perspective distance). Depth-tested in
    // Solids/Rendered like the edges themselves, so an occluded
    // selected edge hides with its object; Wireframe has no face
    // depth to test against, so it draws on top there. Selected
    // edges also get accent endpoint dots (same depth rule) so
    // they read differently from a merely hovered edge and from
    // the owner's unselected edges.
    const drawEdge = (edge, color) => {
      if (!edge || !objectIds.includes(edge.nodeId)) return;
      const verts = worldVerts(edge.nodeId);
      const geometry = new THREE.BufferGeometry().setFromPoints([
        verts[edge.a], verts[edge.b],
      ]);
      // overlayDepthSettings: transparent + LessEqual + late
      // renderOrder, or the coplanar dark model edge (transparent
      // pass) redraws over this highlight — the intermittent
      // missing hover/selected edge in Rendered Perspective.
      const depth = overlayDepthSettings(this.renderMode);
      const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({
        color,
        transparent: depth.transparent,
        depthWrite: depth.depthWrite,
        depthTest: depth.depthTest,
        depthFunc: THREE.LessEqualDepth,
      }));
      line.renderOrder = RENDER_ORDER.elementHighlight;
      this.overlayGroup.add(line);
    };
    const edgeElements = selection.elements.filter((el) => el.kind === 'edge');
    if (this.hover?.kind === 'edge'
      && !selectedKeys.has(elementKey(this.hover))) {
      drawEdge(this.hover, elementStyle('edge', 'hover').color);
    }
    for (const el of edgeElements) {
      const style = elementStyle('edge', stateOf(el));
      drawEdge(el, style.color);
      if (style.endpointDots && objectIds.includes(el.nodeId)) {
        const verts = worldVerts(el.nodeId);
        drawDots([verts[el.a], verts[el.b]], {
          color: style.color, size: style.endpointSize, ring: false,
        }, { depthTest: this.renderMode !== 'wireframe' });
      }
    }

    const drawFace = (face, color, opacity) => {
      if (!face || !objectIds.includes(face.nodeId)) return;
      const node = scene.nodes[face.nodeId];
      const ring = node.mesh.faces[face.index];
      if (!ring) return;
      const verts = worldVerts(face.nodeId);
      const positions = [];
      for (const triangle of triangulateFace(node.mesh, ring)) {
        for (const vi of triangle) {
          positions.push(verts[vi].x, verts[vi].y, verts[vi].z);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      // Fill draws through (depthTest off) so a cycled-to back
      // face selection stays visible in Wireframe; the outline
      // follows the edge depth rule below.
      const highlight = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, depthTest: false,
        depthWrite: false, side: THREE.DoubleSide,
      }));
      highlight.renderOrder = RENDER_ORDER.faceHighlight;
      this.overlayGroup.add(highlight);
    };
    const drawFaceOutline = (face, color) => {
      const ring = scene.nodes[face.nodeId]?.mesh.faces[face.index];
      ring?.forEach((a, i) => drawEdge(
        { nodeId: face.nodeId, a, b: ring[(i + 1) % ring.length] },
        color,
      ));
    };
    if (this.hover?.kind === 'face'
      && !selectedKeys.has(elementKey(this.hover))) {
      // Edge-on hover (picked by screen proximity in an ortho pane)
      // reads bolder than ordinary hover — stronger pale fill plus
      // a pale outline — but stays in the hover family, below a
      // selected face's accent treatment.
      const style = this.hover.edgeOn
        ? edgeOnHoverStyle()
        : elementStyle('face', 'hover');
      drawFace(this.hover, style.color, style.opacity);
      if (style.outline) drawFaceOutline(this.hover, style.color);
    }
    for (const el of selection.elements) {
      if (el.kind !== 'face') continue;
      const style = elementStyle('face', stateOf(el));
      drawFace(el, style.color, style.opacity);
      if (style.outline) drawFaceOutline(el, style.color);
    }

    // Whole-item pre-highlight: hovering an object (Object mode,
    // or a body in an element mode) or a reference plane redraws
    // its edges / border in the pale hover family, brightened
    // when already selected — the same read as element hover, in
    // every mode and render mode. Depth follows the edge rule,
    // so occluded parts hide with the item in Solids/Rendered.
    // A grouped item previews its top-level group (every
    // descendant outlined — that is what a plain click selects);
    // Ctrl/Cmd hover names the drilled item alone.
    if (this.hover?.kind === 'object'
      && !effectiveLocked(scene, this.hover.nodeId)) {
      const node = scene.nodes[this.hover.nodeId];
      const style = objectHoverStyle(this.store.isInSelection(this.hover.nodeId));
      const depth = overlayDepthSettings(this.renderMode);
      const material = new THREE.LineBasicMaterial({
        color: style.color,
        transparent: depth.transparent,
        opacity: style.opacity,
        depthWrite: depth.depthWrite,
        depthTest: depth.depthTest,
        depthFunc: THREE.LessEqualDepth,
      });
      const itemIds = node?.kind === 'group'
        ? descendantsOf(scene, node.id)
        : [this.hover.nodeId];
      const positions = [];
      for (const itemId of itemIds) {
        const item = scene.nodes[itemId];
        if (item?.kind === 'object' && objectIds.includes(item.id)) {
          const verts = worldVerts(item.id);
          for (const [a, b] of edgesOf(item.mesh)) {
            positions.push(verts[a], verts[b]);
          }
        } else if (item?.kind === 'figure') {
          this.updateFigureBillboards();
          const entry = this.figureViews.get(item.id);
          if (entry && !entry.topDown) {
            const outline = figureOutlineMetres(item);
            const cos = Math.cos(entry.sprite.rotation.y);
            const sin = Math.sin(entry.sprite.rotation.y);
            const world = outline.map(([x, y]) => new THREE.Vector3(
              entry.feet[0] + x * cos, entry.feet[1] + y,
              entry.feet[2] - x * sin,
            ));
            world.forEach((point, i) => {
              positions.push(point, world[(i + 1) % world.length]);
            });
          } else if (entry) {
            // Plan hover: shoulders, head and feet outlines.
            const parts = figurePlanParts(item);
            for (const part of [parts.shoulders, parts.head, ...parts.feet]) {
              const ring = part.outline.map(([x, z]) => new THREE.Vector3(
                entry.feet[0] + x, entry.feet[1] + 0.02, entry.feet[2] + z,
              ));
              ring.forEach((point, i) => {
                positions.push(point, ring[(i + 1) % ring.length]);
              });
            }
          }
        } else if (item?.kind === 'reference') {
          const matrix = new THREE.Matrix4()
            .fromArray(worldMatrix(scene, item.id));
          const corners = referenceCorners(item)
            .map((corner) => toVector3(corner).applyMatrix4(matrix));
          corners.forEach((corner, i) => {
            positions.push(corner, corners[(i + 1) % corners.length]);
          });
        }
      }
      if (positions.length) {
        const lines = new THREE.LineSegments(
          new THREE.BufferGeometry().setFromPoints(positions), material,
        );
        lines.renderOrder = RENDER_ORDER.elementHighlight;
        this.overlayGroup.add(lines);
      }
    }

    this.drawGizmo();
    this.drawFaceArrow();
    this.drawPivot();
    this.rebuildPerspectiveCameraOverlay();
  }

  // Label texture for a Perspective camera marker, cached by
  // label + colour (orbit drags rebuild the overlay per move;
  // the text itself never changes). Dark pill, coloured border
  // and text, matching the frustum colour.
  perspectiveCameraLabelTexture(label, color) {
    const key = `${label}|${color}`;
    if (this.cameraLabelTextures.has(key)) {
      return this.cameraLabelTextures.get(key);
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(10, 14, 22, 0.88)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 22);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.font = '600 42px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 2);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.cameraLabelTextures.set(key, texture);
    return texture;
  }

  // Draw every Perspective pane's camera in this ortho pane:
  // position marker (oriented box), frustum cone lines + near /
  // target-plane rectangles with a faint fill, centre view
  // direction with a cone + target diamond, and a text label.
  // Depth-test off so the camera reads through the model, in a
  // blue family distinct from accent/normals/pivot. Never drawn
  // in a Perspective pane itself. Descriptors come from the
  // store provider modeler-app installs (one per Perspective
  // pane); navigation there refreshes this overlay live.
  rebuildPerspectiveCameraOverlay() {
    for (const child of [...this.cameraOverlayGroup.children]) {
      disposeObject(child);
    }
    this.cameraOverlayGroup.clear();
    if (!this.store.showPerspectiveCamera || !this.rig.isOrtho) return;
    const descriptors = this.store.perspectiveCameras?.() ?? [];
    // Screen-constant marker/label sizing in this ortho pane.
    const px = this.rig.metresPerPixel(this.height || 600);
    const size = px * 10;
    descriptors.forEach((descriptor, index) => {
      const frustum = perspectiveCameraFrustum(descriptor);
      if (!frustum) return;
      const color = perspectiveCameraColor(index);
      const add = (object, order = RENDER_ORDER.perspectiveCamera) => {
        object.renderOrder = order;
        this.cameraOverlayGroup.add(object);
        return object;
      };
      const lineMaterial = new THREE.LineBasicMaterial({
        color, transparent: true, opacity: 0.95,
        depthTest: false, depthWrite: false,
      });
      const lineGeometry = new THREE.BufferGeometry();
      lineGeometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(frustum.positions, 3),
      );
      add(new THREE.LineSegments(lineGeometry, lineMaterial));

      // Faint fills on the near / target-plane rectangles so the
      // cone reads as a volume, not just wireframe.
      const fillRect = (corners, opacity) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
          'position',
          new THREE.Float32BufferAttribute([
            ...corners[0], ...corners[1], ...corners[2],
            ...corners[0], ...corners[2], ...corners[3],
          ], 3),
        );
        add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
          color, transparent: true, opacity,
          depthTest: false, depthWrite: false,
          side: THREE.DoubleSide,
        })));
      };
      fillRect(frustum.nearCorners, 0.14);
      fillRect(frustum.farCorners, 0.06);

      const solidMaterial = new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.95,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      });
      const position = toVector3(frustum.position);
      const target = toVector3(frustum.target);
      const forward = toVector3(frustum.forward);
      // Camera body: box oriented by the camera basis (local
      // -Z is the view direction, as in Three.js cameras).
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(size * 1.5, size, size * 1.1),
        solidMaterial,
      );
      body.position.copy(position);
      body.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
        toVector3(frustum.right),
        toVector3(frustum.up),
        forward.clone().negate(),
      ));
      add(body);
      // View-direction cone just in front of the body.
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(size * 0.55, size * 1.7, 20),
        solidMaterial,
      );
      cone.position.copy(position).addScaledVector(
        forward, Math.min(frustum.nearDistance, size * 3.2),
      );
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), forward);
      add(cone);
      // Orbit-target diamond at the far end of the direction line.
      const diamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(size * 0.55),
        solidMaterial,
      );
      diamond.position.copy(target);
      add(diamond);

      // Label pill above the marker in screen space: a plane
      // facing this ortho camera, offset along screen-up.
      const labelWidth = px * 156;
      const labelHeight = px * 30;
      const label = new THREE.Mesh(
        new THREE.PlaneGeometry(labelWidth, labelHeight),
        new THREE.MeshBasicMaterial({
          map: this.perspectiveCameraLabelTexture(frustum.label, color),
          transparent: true, depthTest: false, depthWrite: false,
        }),
      );
      label.position.copy(position).addScaledVector(
        toVector3(this.rig.def.v), labelHeight * 0.5 + size * 1.15,
      );
      label.quaternion.copy(this.rig.orthoCamera.quaternion);
      add(label, RENDER_ORDER.perspectiveCamera + 1);
    });
    this.requestRender();
  }

  // Custom pivot marker layout: world point + screen-constant
  // size (~16px arms), or null when the pivot is disabled.
  pivotLayout() {
    const point = this.store.pivotPoint();
    if (!point) return null;
    const centre = toVector3(point);
    const armPx = 16;
    const size = this.rig.isOrtho
      ? this.rig.metresPerPixel(this.height) * armPx
      : (2 * centre.distanceTo(this.rig.camera.position)
        * Math.tan(this.rig.perspCamera.fov * Math.PI / 360)
        * armPx) / this.height;
    if (!(size > 0) || !Number.isFinite(size)) return null;
    const screen = this.project(centre);
    if (screen.behind) return null;
    return { point, centre, size, screen };
  }

  // Pivot marker under a pane pixel (within 14px of its centre).
  pickPivot(px, py) {
    const layout = this.pivotLayout();
    if (!layout) return null;
    return Math.hypot(px - layout.screen.x, py - layout.screen.y) <= 14
      ? layout : null;
  }

  // Draw the custom pivot: magenta octahedron + world-axis cross,
  // depth-test off, above the gizmo. Distinct from the accent
  // selection / yellow hover family; turns yellow when hot
  // (hovered or being dragged).
  drawPivot() {
    const layout = this.pivotLayout();
    if (!layout) return;
    const { centre, size } = layout;
    const color = this.store.pivotHot ? '#ffd94d' : '#ff4fd8';
    const add = (object) => {
      object.renderOrder = RENDER_ORDER.pivot;
      this.overlayGroup.add(object);
    };
    const arms = [];
    for (const axis of [0, 1, 2]) {
      const dir = new THREE.Vector3();
      dir.setComponent(axis, size);
      arms.push(centre.clone().sub(dir), centre.clone().add(dir));
    }
    add(new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(arms),
      new THREE.LineBasicMaterial({
        color, transparent: true, opacity: 0.95,
        depthTest: false, depthWrite: false,
      }),
    ));
    const diamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(size * 0.42),
      new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.95,
        depthTest: false, depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    diamond.position.copy(centre);
    add(diamond);
  }

  // --- picking ------------------------------------------------------------------
  ndcFromEvent(event) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return {
      x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
      y: -((event.clientY - rect.top) / rect.height) * 2 + 1,
      px: event.clientX - rect.left,
      py: event.clientY - rect.top,
    };
  }

  // A mask in a Solids pane ghosts translucent through its target:
  // drawn visible, so its elements stay pickable and it never
  // occludes anything else. (Wireframe masks are plain edges —
  // no occlusion there anyway; Rendered masks aren't drawn.)
  isGhostMask(nodeId) {
    return this.renderMode === 'solids'
      && isBooleanModifier(this.store.scene, nodeId);
  }

  // Raycast every pick mesh, both triangle sides: the back face of
  // a cube is a legitimate pick/cycle candidate in Wireframe, and
  // an open mesh's inside surface is the visible surface in
  // Solids/Rendered. Material side is restored before returning,
  // so rendering is untouched. Hits nearest-first:
  // {nodeId, faceIndex, point, distance, ghost, key}.
  // Raycast helper: face materials may be an array (material
  // groups); flip every material to DoubleSide and back.
  withDoubleSide(fn) {
    const saved = [];
    for (const mesh of this.pickMeshes) {
      const materials = Array.isArray(mesh.material)
        ? mesh.material : [mesh.material];
      for (const material of materials) {
        saved.push([material, material.side]);
        material.side = THREE.DoubleSide;
      }
    }
    try {
      return fn();
    } finally {
      for (const [material, side] of saved) material.side = side;
    }
  }

  surfaceHits(ndc) {
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.rig.camera);
    this.raycaster.far = Infinity;
    const hits = this.withDoubleSide(
      () => this.raycaster.intersectObjects(this.pickMeshes, false),
    );
    return hits.map((hit) => {
      const nodeId = hit.object.userData.nodeId;
      const faceIndex = hit.object.geometry.userData.triangleFaceIds[hit.faceIndex];
      return {
        nodeId,
        faceIndex,
        point: hit.point,
        distance: hit.distance,
        ghost: this.isGhostMask(nodeId),
        key: `face:${nodeId}:${faceIndex}`,
      };
    });
  }

  // Is a world point directly visible from this pane's camera?
  // Wireframe: always (through-selection). Solids/Rendered: no
  // object surface may sit in front of it along the camera ray —
  // the point's own surface is hit at its own depth and absorbed
  // by the epsilon. Ghost masks neither occlude nor are occluded.
  // Reference planes never occlude element picking (clicks pass
  // through them outside Object mode, as before). Cached per
  // point+camera; rebuild() clears it when occluders move.
  isPointVisible(point, nodeId = null) {
    if (!occlusionPicking(this.renderMode)) return true;
    if (nodeId && this.isGhostMask(nodeId)) return true;
    const camera = this.rig.camera;
    const key = [
      camera.position.toArray().map((v) => v.toFixed(3)).join(','),
      camera.quaternion.toArray().map((v) => v.toFixed(4)).join(','),
      point.toArray().map((v) => v.toFixed(4)).join(','),
    ].join('|');
    const cached = this.visibilityCache.get(key);
    if (cached !== undefined) return cached;
    const direction = point.clone().sub(camera.position);
    const distance = direction.length();
    this.raycaster.set(camera.position, direction.normalize());
    this.raycaster.far = distance - occlusionEpsilon(distance);
    const hits = this.withDoubleSide(
      () => this.raycaster.intersectObjects(this.pickMeshes, false),
    );
    this.raycaster.far = Infinity;
    const visible = !hits.some((hit) => !this.isGhostMask(hit.object.userData.nodeId));
    if (this.visibilityCache.size > 4000) this.visibilityCache.clear();
    this.visibilityCache.set(key, visible);
    return visible;
  }

  // Any of these points visible? (A face/edge with one visible
  // corner is a visible element for marquee/edge-on purposes.)
  anyPointVisible(points, nodeId = null) {
    return points.some((point) => this.isPointVisible(point, nodeId));
  }

  // Face candidates under the cursor, nearest first, occlusion
  // applied (picking.js visibleFaceHits): Wireframe gets the whole
  // stack for click cycling; Solids/Rendered only the visible
  // surface (plus ghost-mask faces). faceIndex -1 is mask-cavity
  // surface — it occludes like any surface but is not an editable
  // face, so it never appears here.
  pickFaceCandidates(ndc) {
    return visibleFaceHits(this.surfaceHits(ndc), this.renderMode)
      .filter((hit) => hit.faceIndex >= 0);
  }

  // Single face/object hit for Object mode and fallbacks.
  // Returns {nodeId, faceIndex, point} or null. In Solids/Wireframe
  // a mask ghosts through its target, so a click on the ghost
  // selects the mask even though the target's surface is nearer
  // the camera. Rendered panes never contain mask meshes.
  pickFace(ndc) {
    const hits = this.surfaceHits(ndc);
    const hit = (this.renderMode !== 'rendered'
      && hits.find((h) => isBooleanModifier(this.store.scene, h.nodeId)))
      || hits[0];
    if (!hit) return null;
    return { nodeId: hit.nodeId, faceIndex: hit.faceIndex, point: hit.point };
  }

  // Edge-on faces near the cursor (Face mode, ortho panes): a face
  // perpendicular to the image plane projects to a sliver a raycast
  // can't hit, so project every pickable face to screen space and
  // take the edge-on ones within a few pixels, ordered for hover /
  // click cycling. Solids/Rendered: only edge-on faces with a
  // visible corner compete (a top face's front edge is visible;
  // the same face on a box hidden behind another is not).
  // Returns [{nodeId, faceIndex, point, edgeOn:true, dist}].
  pickEdgeOnFaceCandidates(px, py) {
    if (!this.rig.isOrtho) return [];
    const viewDir = new THREE.Vector3();
    this.rig.camera.getWorldDirection(viewDir);
    const candidates = [];
    for (const nodeId of this.pickableObjectIds()) {
      const node = this.store.scene.nodes[nodeId];
      const matrix = worldMatrix(this.store.scene, nodeId);
      const verts = this.worldVertices(nodeId);
      const screen = verts.map((p) => this.project(p));
      node.mesh.faces.forEach((ring, index) => {
        const normal = transformDirection(matrix, faceNormal(node.mesh, index));
        const length = Math.hypot(...normal) || 1;
        const unit = normal.map((c) => c / length);
        if (!isEdgeOn(unit, viewDir.toArray())) return;
        if (!this.anyPointVisible(ring.map((vi) => verts[vi]), nodeId)) return;
        const centroid = ring.reduce(
          (acc, vi) => acc.add(verts[vi]), new THREE.Vector3(),
        ).multiplyScalar(1 / ring.length);
        candidates.push({
          nodeId,
          index,
          polygon: ring.map((vi) => [screen[vi].x, screen[vi].y]),
          edgeOn: true,
          camDist: centroid.distanceTo(this.rig.camera.position),
          point: centroid,
        });
      });
    }
    return pickEdgeOnFaces(candidates, px, py).map((hit) => ({
      nodeId: hit.nodeId,
      faceIndex: hit.index,
      point: hit.point,
      edgeOn: true,
      dist: hit.dist,
    }));
  }

  // Two-point face cleave ghost: nearest point on a VISIBLE edge
  // of the given face to the cursor, however far away (the ghost
  // clamps onto the nearest edge). Visibility is judged at the
  // candidate point itself, so in Solids/Rendered an edge hidden
  // behind the object never wins, while a partly visible edge
  // still offers its visible stretch; Wireframe sees through.
  // Returns { a, b, t, x, y, dist, ax, ay, bx, by, world,
  // worldA, worldB } (a/b vertex indices, t along a->b, x/y the
  // ghost in pane pixels, world* THREE.Vector3) or null when no
  // edge of the face is visible in this pane.
  faceCleavePoint(px, py, nodeId, faceIndex) {
    const node = this.store.scene.nodes[nodeId];
    const ring = node?.kind === 'object' ? node.mesh.faces[faceIndex] : null;
    if (!ring) return null;
    const verts = this.worldVertices(nodeId);
    const screen = verts.map((point) => this.project(point));
    const edges = ring.map((a, i) => {
      const b = ring[(i + 1) % ring.length];
      return {
        a,
        b,
        ax: screen[a].x,
        ay: screen[a].y,
        bx: screen[b].x,
        by: screen[b].y,
        behind: screen[a].behind && screen[b].behind,
      };
    }).filter((edge) => !edge.behind);
    // Rank by screen distance, then take the nearest whose point
    // is actually visible (usually the first).
    const ranked = edges
      .map((edge) => nearestEdgePoint2D(px, py, [edge]))
      .sort((x, y) => x.dist - y.dist);
    for (const hit of ranked) {
      const world = verts[hit.a].clone().lerp(verts[hit.b], hit.t);
      if (!this.isPointVisible(world, nodeId)) continue;
      return {
        ...hit,
        world,
        worldA: verts[hit.a],
        worldB: verts[hit.b],
        // Every vertex of the object (world + pane pixels), for
        // Shift alignment snapping against vertices on other
        // edges; `face` marks the cleaved face's own vertices.
        vertices: verts.map((point, index) => ({
          index,
          world: point,
          x: screen[index].x,
          y: screen[index].y,
          behind: screen[index].behind,
          face: ring.includes(index),
        })),
      };
    }
    return null;
  }

  // Raycast reference planes (Object mode only — the pick list is
  // built that way; locked/hidden planes never enter it, so clicks
  // pass through them). Returns {nodeId, point, distance, depth}.
  pickReference(ndc) {
    if (!this.referencePickMeshes.length) return null;
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.rig.camera);
    const [hit] = this.raycaster.intersectObjects(this.referencePickMeshes, false);
    if (!hit) return null;
    const nodeId = hit.object.userData.nodeId;
    return {
      nodeId,
      point: hit.point,
      distance: hit.distance,
      depth: this.store.scene.nodes[nodeId].depth,
    };
  }

  // Raycast figure sprites (Object mode only — the pick list is
  // built that way; locked/hidden figures never enter it). Only
  // the currently shown representation picks: plan disc when
  // overhead/underneath, sprite otherwise. Returns
  // {nodeId, point, distance} or null.
  pickFigure(ndc) {
    if (!this.figurePickMeshes.length) return null;
    this.updateFigureBillboards();
    const meshes = this.figurePickMeshes
      .filter((mesh) => mesh.parent?.visible);
    if (!meshes.length) return null;
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.rig.camera);
    const [hit] = this.withDoubleSide(
      () => this.raycaster.intersectObjects(meshes, false),
    );
    if (!hit) return null;
    return {
      nodeId: hit.object.userData.nodeId,
      point: hit.point,
      distance: hit.distance,
    };
  }

  project(worldPoint) {
    const ndc = worldPoint.clone().project(this.rig.camera);
    return {
      x: ((ndc.x + 1) / 2) * this.width,
      y: ((1 - ndc.y) / 2) * this.height,
      behind: ndc.z > 1,
    };
  }

  worldVertices(nodeId) {
    const matrix = new THREE.Matrix4().fromArray(worldMatrix(this.store.scene, nodeId));
    return this.store.scene.nodes[nodeId].mesh.vertices
      .map((v) => toVector3(v).applyMatrix4(matrix));
  }

  objectIds() {
    const { scene, isolation } = this.store;
    const isolated = isolation ? isolatedNodeIds(scene, isolation) : null;
    return Object.values(scene.nodes)
      .filter((n) => n.kind === 'object'
        && (!isolated || isolated.has(n.id)))
      .map((n) => n.id);
  }

  // Active-object vertices within `thresholdPx` of the cursor,
  // screen-space, ordered for hover/click/cycling (nearest screen
  // distance; coincident front/back corners order by depth). Only
  // the active objects are considered, so a neighbouring object's
  // coincident corner can never win the click. Solids/Rendered:
  // occluded vertices are not candidates at all — in an ortho
  // front view only the 4 front corners of a cube can be grabbed;
  // Wireframe keeps all 8 and cycling walks front -> back.
  pickVertexCandidates(px, py, thresholdPx = 12, { allObjects = false } = {}) {
    const candidates = [];
    const cameraPos = this.rig.camera.position;
    // allObjects: Ctrl/Cmd group-drill picking — every pickable
    // object's vertices are candidates, active or not.
    const nodeIds = allObjects
      ? this.pickableObjectIds()
      : this.activeVertexObjectIds();
    for (const nodeId of nodeIds) {
      this.worldVertices(nodeId).forEach((point, index) => {
        const s = this.project(point);
        if (s.behind) return;
        const dist = Math.hypot(s.x - px, s.y - py);
        if (dist >= thresholdPx) return;
        if (!this.isPointVisible(point, nodeId)) return;
        candidates.push({
          nodeId, index, dist, camDist: point.distanceTo(cameraPos), point,
        });
      });
    }
    return orderPickCandidates(candidates);
  }

  pickVertex(px, py, thresholdPx = 12) {
    return this.pickVertexCandidates(px, py, thresholdPx)[0] ?? null;
  }

  // Edges within `thresholdPx`, screen-space point-to-segment,
  // ordered for hover/click/cycling. Solids/Rendered: the edge's
  // closest point to the cursor must be directly visible — a back
  // edge behind the front face is not a candidate, while a
  // silhouette edge (closest point outside the filled silhouette)
  // still is. Wireframe: every edge, cycling front -> back.
  pickEdgeCandidates(px, py, thresholdPx = 10) {
    const candidates = [];
    for (const nodeId of this.pickableObjectIds()) {
      const verts = this.worldVertices(nodeId);
      const screen = verts.map((point) => this.project(point));
      for (const [a, b] of edgesOf(this.store.scene.nodes[nodeId].mesh)) {
        const p = screen[a];
        const q = screen[b];
        if (p.behind && q.behind) continue;
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const lengthSq = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((px - p.x) * dx + (py - p.y) * dy) / lengthSq));
        const dist = Math.hypot(px - (p.x + t * dx), py - (p.y + t * dy));
        if (dist >= thresholdPx) continue;
        const point = verts[a].clone().lerp(verts[b], t);
        if (!this.isPointVisible(point, nodeId)) continue;
        const midpoint = verts[a].clone().add(verts[b]).multiplyScalar(0.5);
        candidates.push({
          nodeId,
          a,
          b,
          dist,
          camDist: point.distanceTo(this.rig.camera.position),
          midpoint,
          point,
        });
      }
    }
    return orderPickCandidates(candidates);
  }

  pickEdge(px, py, thresholdPx = 10) {
    return this.pickEdgeCandidates(px, py, thresholdPx)[0] ?? null;
  }

  // Marquee selection in this pane: project candidate points to
  // pane pixels and keep those inside `rect` (marquee.js). Vertex
  // mode deliberately considers ALL pickable objects, not just the
  // active ones — a marquee is an explicit sweep (e.g. all 8 corners
  // of a cube with nothing selected yet); the owners become the
  // active objects once selected. Edge = midpoint inside, Face =
  // centroid inside, Object = mesh centroid inside (reference
  // planes by their origin, when pickable in this pane).
  // Occlusion follows click picking: in Solids/Rendered a swept
  // element must be directly visible (vertex itself; edge/face/
  // object with a visible endpoint/corner/vertex — so sweeping a
  // cube from the front takes its front/top/side faces but not the
  // back face, and only the 4 front vertices); Wireframe sweeps
  // through everything. Reference planes keep their old rule.
  // Returns { elements } or { nodeIds } for the store.
  marqueeSelect(rect, mode) {
    const { scene } = this.store;
    if (mode === 'object') {
      const candidates = [];
      for (const nodeId of this.pickableObjectIds()) {
        const verts = this.worldVertices(nodeId);
        const centroid = verts.reduce(
          (acc, point) => acc.add(point), new THREE.Vector3(),
        ).multiplyScalar(1 / Math.max(verts.length, 1));
        candidates.push({
          nodeId,
          ...this.project(centroid),
          visible: this.anyPointVisible(verts, nodeId),
        });
      }
      for (const node of Object.values(scene.nodes)) {
        if (node.kind !== 'reference') continue;
        if (!isReferencePickable(node, {
          mode,
          perspective: !this.rig.isOrtho && !this.store.isolation,
          visibility: this.displayVisibility(node.id),
          locked: effectiveLocked(scene, node.id),
        })) continue;
        const matrix = new THREE.Matrix4()
          .fromArray(worldMatrix(scene, node.id));
        // Marquee tests the quad centre (baked offset included),
        // not the node origin an apply may have moved to 0.
        const origin = new THREE.Vector3(...referenceCenter(node))
          .applyMatrix4(matrix);
        candidates.push({ nodeId: node.id, ...this.project(origin), visible: true });
      }
      for (const node of Object.values(scene.nodes)) {
        if (node.kind !== 'figure') continue;
        if (!isFigurePickable(node, {
          mode,
          visibility: this.displayVisibility(node.id),
          locked: effectiveLocked(scene, node.id),
        })) continue;
        const feet = worldPosition(scene, node.id);
        const centre = [feet[0], feet[1] + node.height / 2, feet[2]];
        candidates.push({
          nodeId: node.id,
          ...this.project(toVector3(centre)),
          visible: true,
        });
      }
      return {
        nodeIds: candidatesInRect(candidates, rect)
          .filter((c) => c.visible).map((c) => c.nodeId),
      };
    }
    const candidates = [];
    for (const nodeId of this.pickableObjectIds()) {
      const node = scene.nodes[nodeId];
      const verts = this.worldVertices(nodeId);
      const screen = verts.map((point) => this.project(point));
      if (mode === 'vertex') {
        screen.forEach((point, index) => candidates.push({
          element: { kind: 'vertex', nodeId, index },
          ...point,
          visible: this.isPointVisible(verts[index], nodeId),
        }));
      } else if (mode === 'edge') {
        for (const [a, b] of edgesOf(node.mesh)) {
          candidates.push({
            element: { kind: 'edge', nodeId, a, b },
            x: (screen[a].x + screen[b].x) / 2,
            y: (screen[a].y + screen[b].y) / 2,
            behind: screen[a].behind && screen[b].behind,
            visible: this.anyPointVisible([verts[a], verts[b]], nodeId),
          });
        }
      } else if (mode === 'face') {
        node.mesh.faces.forEach((ring, index) => {
          const centroid = ring.reduce(
            (acc, vi) => acc.add(verts[vi]), new THREE.Vector3(),
          ).multiplyScalar(1 / ring.length);
          candidates.push({
            element: { kind: 'face', nodeId, index },
            ...this.project(centroid),
            visible: this.anyPointVisible(
              [centroid, ...ring.map((vi) => verts[vi])], nodeId,
            ),
          });
        });
      }
    }
    return {
      elements: candidatesInRect(candidates, rect)
        .filter((c) => c.visible).map((c) => c.element),
    };
  }

  // World-space bounds of everything (visible reference plane
  // corners included so framing shows the blueprint too), as a
  // THREE.Box3 for CameraRig.frame. Empty scenes get a default box.
  sceneBounds() {
    return ThreeView.toBox3(sceneBoundsWorld(this.store.scene));
  }

  // What Frame (F) fits in this pane: the selection when something
  // is selected (objects/groups/elements/reference planes), the
  // whole scene only when nothing is. Returns the Box3 plus which
  // of the two it was, so the controller can say so in the status.
  frameBounds(selection = this.store.selection) {
    const { scene, isolation } = this.store;
    if (isolation) {
      // Frame the isolated set, not the vanished scene. An
      // element selection inside the set still frames just the
      // element(s) (the face that was isolated); a selection
      // outside the set (changed while isolated) frames the set
      // rather than an invisible item.
      const isolated = isolatedNodeIds(scene, isolation);
      const elementsInside = selection.elements?.length
        && selection.elements.every((el) => isolated.has(el.nodeId));
      const bounds = elementsInside
        ? selectionBoundsWorld(scene, selection)
        : selectionBoundsWorld(scene, {
          nodes: isolation.rootIds, elements: [],
        });
      return { box: ThreeView.toBox3(bounds), framedSelection: true };
    }
    const { bounds, framedSelection } = frameBoundsWorld(scene, selection);
    return { box: ThreeView.toBox3(bounds), framedSelection };
  }

  static toBox3(bounds) {
    if (!bounds) {
      return new THREE.Box3(
        new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1),
      );
    }
    return new THREE.Box3(
      new THREE.Vector3(...bounds.min), new THREE.Vector3(...bounds.max),
    );
  }
}
