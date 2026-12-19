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
// border depth-tests too, so it never overlays the model. 'front'
// (renderOrder 7, no depth test) overlays the model for tracing;
// 'normal' depth-tests like any transparent object.

import * as THREE from 'three';
import { edgesOf, faceNormal } from '../model/mesh-data.js';
import {
  activeVertexObjectIds, isMask, masksApplyingTo, worldMatrix,
} from '../model/scene-model.js';
import { isReferencePickable, referenceHeight } from '../model/reference.js';
import { transformPoint, transformDirection } from '../model/mat4.js';
import { isEdgeOn, pickEdgeOnFace } from './face-picking.js';
import { subtractMeshes } from '../model/csg.js';
import { buildGrid, disposeObject } from './grid.js';
import {
  GRID_EXTENT_SCALE, gridViewState, needsGridRebuild,
} from './grid-coverage.js';
import { isRenderMode } from './render-modes.js';
import { normalLinePositions } from './normals.js';
import { candidatesInRect } from './marquee.js';
import { elementKey } from '../app/store.js';

const ACCENT = '#ffb454';
const HOVER = '#ffe1b0';
const MASK_TINT = '#ff5fd2'; // masks read magenta in Solids/Wireframe
const NORMAL_COLOR = '#2ee66b'; // face-normal arrows, distinct from both

const toVector3 = ([x, y, z]) => new THREE.Vector3(x, y, z);

// Triangulate polygon faces (fan) into a flat-shaded BufferGeometry.
// userData.triangleFaceIds maps each rendered triangle back to its
// model face index for picking.
const buildFaceGeometry = (mesh) => {
  const positions = [];
  const triangleFaceIds = [];
  mesh.faces.forEach((face, faceIndex) => {
    for (let i = 1; i + 1 < face.length; i += 1) {
      for (const vi of [face[0], face[i], face[i + 1]]) {
        positions.push(...mesh.vertices[vi]);
      }
      triangleFaceIds.push(faceIndex);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.userData.triangleFaceIds = triangleFaceIds;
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
  constructor(container, store, rig, renderMode = 'rendered') {
    this.container = container;
    this.store = store;
    this.rig = rig;
    // 'rendered' | 'solids' | 'wireframe' — this pane only; see
    // render-modes.js. Materials are chosen per mode in rebuild().
    this.renderMode = isRenderMode(renderMode) ? renderMode : 'rendered';
    this.hover = null; // {kind:'vertex'|'edge'|'face'|'object', ...} or null
    this.raycaster = new THREE.Raycaster();
    this.pickMeshes = []; // face meshes with userData.nodeId
    this.referencePickMeshes = []; // pickable reference planes only
    this.textureCache = new Map(); // image data URL -> THREE.Texture
    this.renderQueued = false;
    this.csgCache = new Map(); // world-geometry key -> subtractMeshes result
    this.gridState = null; // gridViewState the current grid was built for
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
    this.scene.add(this.gridGroup, this.modelGroup, this.overlayGroup);

    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.rebuild();
  }

  setRenderMode(mode) {
    if (!isRenderMode(mode) || mode === this.renderMode) return;
    this.renderMode = mode;
    this.rebuild();
  }

  // Face + edge materials for one object in this pane's render mode.
  // Selection must read in every mode: accent edges everywhere, plus
  // emissive (rendered) / lightened fill (solids). Wireframe
  // faces use an invisible material — the mesh stays in pickMeshes,
  // so face/vertex/edge picking and dragging are unaffected.
  materialsFor(node, selected, { ghost = false } = {}) {
    const accent = new THREE.Color(ACCENT);
    if (this.renderMode === 'wireframe') {
      const edgeColor = selected
        ? accent
        : ghost
          ? new THREE.Color(MASK_TINT)
          : new THREE.Color(node.color).lerp(new THREE.Color('#ffffff'), 0.3);
      return {
        face: new THREE.MeshBasicMaterial({ visible: false }),
        edge: new THREE.LineBasicMaterial({ color: edgeColor }),
      };
    }
    if (this.renderMode === 'solids') {
      const fill = new THREE.Color(node.color);
      if (ghost) fill.lerp(new THREE.Color(MASK_TINT), 0.45);
      if (selected) fill.lerp(new THREE.Color('#ffffff'), 0.22);
      return {
        // Masks ghost through other solids (no depth test, translucent)
        // so a mask inside its target stays visible for positioning.
        face: new THREE.MeshBasicMaterial({
          color: fill,
          transparent: ghost,
          opacity: ghost ? 0.38 : 1,
          depthTest: !ghost,
          depthWrite: !ghost,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
        edge: new THREE.LineBasicMaterial({
          color: selected ? ACCENT : ghost ? MASK_TINT : '#14181f',
          transparent: ghost,
          opacity: ghost ? 0.9 : 1,
          depthTest: !ghost,
        }),
      };
    }
    return {
      face: new THREE.MeshStandardMaterial({
        color: node.color,
        roughness: 0.65,
        metalness: 0.05,
        flatShading: true,
        emissive: selected ? new THREE.Color(node.color).multiplyScalar(0.25) : 0x000000,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
      edge: new THREE.LineBasicMaterial({ color: selected ? ACCENT : '#14181f' }),
    };
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.cachedWidth = w;
    this.cachedHeight = h;
    this.renderer.setSize(w, h);
    this.rig.setAspect(w / h);
    this.rebuildGrid();
    this.requestRender();
  }

  get width() { return this.cachedWidth || this.container.clientWidth; }

  get height() { return this.cachedHeight || this.container.clientHeight; }

  requestRender() {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.renderer.render(this.scene, this.rig.camera);
    });
  }

  // Rebuild the grid only when the cached one no longer covers the
  // view (grid-coverage.js). This runs on every pan pointermove, so
  // the common case must be a cheap state comparison — rebuilding
  // fresh geometry/materials per move (and leaking the old GPU
  // buffers) was the jumpy-panning bug. The grid is built covering
  // GRID_EXTENT_SCALE x the frustum, so ordinary pans reuse it.
  rebuildGrid() {
    if (!this.rig.isOrtho) {
      if (this.gridState) {
        for (const child of [...this.gridGroup.children]) disposeObject(child);
        this.gridGroup.clear();
        this.gridState = null;
      }
      this.requestRender();
      return;
    }
    const next = gridViewState({
      view: this.rig.view,
      def: this.rig.def,
      center: this.rig.center,
      frustumHeight: this.rig.frustumHeight,
      aspect: this.rig.aspect,
      cell: this.store.grid.cell,
    });
    if (!needsGridRebuild(this.gridState, next)) {
      this.requestRender();
      return;
    }
    for (const child of [...this.gridGroup.children]) disposeObject(child);
    this.gridGroup.clear();
    const grid = buildGrid({
      def: this.rig.def,
      center: this.rig.center,
      frustumHeight: this.rig.frustumHeight,
      aspect: this.rig.aspect,
      cell: this.store.grid.cell,
      extentScale: GRID_EXTENT_SCALE,
    });
    // renderOrder does not propagate from a Group to its children,
    // so stamp it on the LineSegments themselves: transparent pass,
    // after 'behind' reference planes (-2), over the opaque model.
    grid.traverse((child) => { child.renderOrder = -1; });
    this.gridGroup.add(grid);
    this.gridState = next;
    this.requestRender();
  }


  // A node's mesh transformed into world space (for CSG).
  worldMesh(id) {
    const node = this.store.scene.nodes[id];
    const matrix = worldMatrix(this.store.scene, id);
    return {
      vertices: node.mesh.vertices.map((v) => transformPoint(matrix, v)),
      faces: node.mesh.faces,
    };
  }

  // Rendered-mode cut result for a masked target: target minus every
  // mask volume, built in world space (added at the model root, not
  // under the node's own transform). Cached on the exact world
  // geometry so selection/mode changes don't recompute the CSG;
  // moving anything changes the key and recomputes live.
  buildMaskedObject(id, maskIds, selected) {
    const node = this.store.scene.nodes[id];
    const target = this.worldMesh(id);
    const masks = maskIds.map((maskId) => this.worldMesh(maskId));
    const key = JSON.stringify([target, masks]);
    let result = this.csgCache.get(key);
    if (!result) {
      result = subtractMeshes(target, masks);
      if (this.csgCache.size > 40) this.csgCache.clear();
      this.csgCache.set(key, result);
    }
    const group = new THREE.Group();
    if (!result.triangles.length) return group; // fully masked away
    const positions = [];
    const normals = [];
    const triangleFaceIds = [];
    for (const triangle of result.triangles) {
      for (const point of triangle.points) {
        positions.push(...point);
        normals.push(...triangle.normal);
      }
      triangleFaceIds.push(triangle.faceIndex);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.userData.triangleFaceIds = triangleFaceIds;
    const mesh = new THREE.Mesh(geometry, this.materialsFor(node, selected).face);
    mesh.userData.nodeId = id;
    this.pickMeshes.push(mesh);
    group.add(mesh);
    if (result.edges.length) {
      const edgePositions = [];
      for (const [a, b] of result.edges) edgePositions.push(...a, ...b);
      const edgeGeometry = new THREE.BufferGeometry();
      edgeGeometry.setAttribute(
        'position', new THREE.Float32BufferAttribute(edgePositions, 3),
      );
      group.add(new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({
        color: selected ? ACCENT : '#14181f',
      })));
    }
    return group;
  }

  // Objects whose vertices/edges can be picked in this pane. In a
  // Rendered pane a pure mask is not drawn, so it is not pickable
  // there either (position it in a Solids/Wireframe pane or outliner);
  // a mask that is itself masked is drawn cut, so it stays pickable.
  pickableObjectIds() {
    const { scene } = this.store;
    return this.objectIds().filter((id) => !(
      this.renderMode === 'rendered'
      && isMask(scene, id)
      && !masksApplyingTo(scene, id).length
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
      texture.anisotropy = 4;
      this.textureCache.set(image, texture);
    }
    return texture;
  }

  // One reference plane: unlit textured quad + border (accent when
  // selected, faint otherwise so a white image still shows its extent).
  // Flip is baked into the geometry UVs, not the shared texture, so
  // two planes sharing an image can flip independently.
  buildReference(node, selected) {
    const group = new THREE.Group();
    const height = referenceHeight(node);
    const geometry = new THREE.PlaneGeometry(node.width, height);
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i += 1) {
      if (node.flipH) uv.setX(i, 1 - uv.getX(i));
      if (node.flipV) uv.setY(i, 1 - uv.getY(i));
    }
    const depth = node.depth;
    // 'behind' must truly sit under grid + model (see file header):
    // full opacity renders in the opaque pass before the boxes;
    // below full opacity it depth-tests against the model's depth.
    const behindOpaque = depth === 'behind' && node.opacity >= 1;
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      map: node.image ? this.textureFor(node.image) : null,
      color: node.image ? 0xffffff : 0x59637a,
      transparent: !behindOpaque,
      // Opaque-pass Behind planes still cut out fully transparent
      // PNG pixels instead of showing their RGB.
      alphaTest: behindOpaque ? 0.01 : 0,
      opacity: node.opacity,
      side: node.side === 'both' ? THREE.DoubleSide : THREE.FrontSide,
      depthTest: depth === 'normal' || (depth === 'behind' && !behindOpaque),
      depthWrite: false,
      toneMapped: false, // blueprint colours stay true
    }));
    mesh.renderOrder = depth === 'behind' ? -2 : depth === 'front' ? 7 : 1;
    mesh.userData.nodeId = node.id;
    if (isReferencePickable(node, {
      mode: this.store.mode, perspective: !this.rig.isOrtho,
    })) {
      this.referencePickMeshes.push(mesh);
    }
    const w = node.width / 2;
    const h = height / 2;
    const borderGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-w, -h, 0), new THREE.Vector3(w, -h, 0),
      new THREE.Vector3(w, h, 0), new THREE.Vector3(-w, h, 0),
    ]);
    const border = new THREE.LineLoop(borderGeometry, new THREE.LineBasicMaterial({
      color: selected ? ACCENT : '#59637a',
      transparent: true,
      opacity: selected ? 1 : 0.55,
      // 'behind'/'normal' borders depth-test so they don't overlay
      // the model; only a 'front' (tracing) border draws over it.
      depthTest: depth !== 'front',
    }));
    border.renderOrder = mesh.renderOrder + 0.5;
    group.add(mesh, border);
    return group;
  }

  // Full rebuild from the model: node hierarchy, meshes, selection overlays.
  rebuild() {
    for (const child of [...this.modelGroup.children]) disposeObject(child);
    this.modelGroup.clear();
    this.pickMeshes = [];
    this.referencePickMeshes = [];
    // Dispose cached textures no longer referenced by the scene
    // (plane deleted / image replaced / scene imported).
    const liveImages = new Set(Object.values(this.store.scene.nodes)
      .filter((n) => n.kind === 'reference' && n.image)
      .map((n) => n.image));
    for (const [image, texture] of this.textureCache) {
      if (!liveImages.has(image)) {
        texture.dispose();
        this.textureCache.delete(image);
      }
    }
    const { scene } = this.store;
    const maskedObjects = []; // world-space CSG results, added at root
    const buildNode = (id) => {
      const node = scene.nodes[id];
      const object = new THREE.Group();
      object.position.set(...node.position);
      object.rotation.set(...node.rotationDeg.map((d) => d * Math.PI / 180));
      if (node.kind === 'group') {
        node.children.forEach((child) => object.add(buildNode(child)));
      } else if (node.kind === 'reference') {
        // Shown in every render mode; hidden when toggled off, or in
        // perspective panes the plane opts out of.
        if (node.visible && (this.rig.isOrtho || node.showInPerspective)) {
          object.add(this.buildReference(node, this.store.isInSelection(id)));
        }
      } else if (this.renderMode === 'rendered' && masksApplyingTo(scene, id).length) {
        // Masked target: draw the cut result (world space, root level).
        maskedObjects.push(this.buildMaskedObject(
          id, masksApplyingTo(scene, id), this.store.isInSelection(id),
        ));
      } else if (this.renderMode === 'rendered' && isMask(scene, id)) {
        // Pure mask: not drawn (and not pickable) in Rendered panes.
      } else {
        const selected = this.store.isInSelection(id);
        const ghost = isMask(scene, id); // Solids/Wireframe: show the mask
        const materials = this.materialsFor(node, selected, { ghost });
        const mesh = new THREE.Mesh(buildFaceGeometry(node.mesh), materials.face);
        mesh.userData.nodeId = id;
        if (ghost && this.renderMode === 'solids') mesh.renderOrder = 5;
        this.pickMeshes.push(mesh);
        const edges = new THREE.LineSegments(
          buildEdgeGeometry(node.mesh),
          materials.edge,
        );
        if (ghost && this.renderMode === 'solids') edges.renderOrder = 6;
        object.add(mesh, edges);
      }
      return object;
    };
    scene.roots.forEach((id) => this.modelGroup.add(buildNode(id)));
    maskedObjects.forEach((object) => this.modelGroup.add(object));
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
        lines.renderOrder = 7;
        this.overlayGroup.add(lines);
      }
    }

    if (mode === 'vertex') {
      const positions = [];
      const colors = [];
      const base = new THREE.Color('#dbe4f5');
      const hot = new THREE.Color(ACCENT);
      // Dots only for the active objects (element owners after a
      // marquee); hover on another object never enters this loop.
      const hotVertices = new Set(selection.elements
        .filter((el) => el.kind === 'vertex').map(elementKey));
      for (const nodeId of this.activeVertexObjectIds()) {
        worldVerts(nodeId).forEach((p, index) => {
          positions.push(p.x, p.y, p.z);
          const isHot = hotVertices.has(elementKey({ kind: 'vertex', nodeId, index }))
            || (this.hover?.kind === 'vertex' && this.hover.nodeId === nodeId
              && this.hover.index === index);
          const c = isHot ? hot : base;
          colors.push(c.r, c.g, c.b);
        });
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      const points = new THREE.Points(geometry, new THREE.PointsMaterial({
        size: 9, sizeAttenuation: false, vertexColors: true, depthTest: false,
      }));
      points.renderOrder = 10;
      this.overlayGroup.add(points);
    }

    const drawEdge = (edge, color, radius) => {
      if (!edge || !objectIds.includes(edge.nodeId)) return;
      const verts = worldVerts(edge.nodeId);
      const a = verts[edge.a];
      const b = verts[edge.b];
      const length = a.distanceTo(b);
      if (!length) return;
      const tube = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius, length, 8),
        new THREE.MeshBasicMaterial({ color, depthTest: false }),
      );
      tube.position.copy(a).add(b).multiplyScalar(0.5);
      tube.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize(),
      );
      tube.renderOrder = 9;
      this.overlayGroup.add(tube);
    };
    // Tube radius scales with zoom so highlights stay a constant screen size.
    const pxWorld = this.rig.isOrtho ? this.rig.frustumHeight / Math.max(this.height, 1) : 0.02;
    if (this.hover?.kind === 'edge') drawEdge(this.hover, HOVER, pxWorld * 2.5);
    for (const el of selection.elements) {
      if (el.kind === 'edge') drawEdge(el, ACCENT, pxWorld * 3);
    }

    const drawFace = (face, color, opacity) => {
      if (!face || !objectIds.includes(face.nodeId)) return;
      const node = scene.nodes[face.nodeId];
      const ring = node.mesh.faces[face.index];
      if (!ring) return;
      const verts = worldVerts(face.nodeId);
      const positions = [];
      for (let i = 1; i + 1 < ring.length; i += 1) {
        for (const vi of [ring[0], ring[i], ring[i + 1]]) {
          positions.push(verts[vi].x, verts[vi].y, verts[vi].z);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      const highlight = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity, depthTest: false, side: THREE.DoubleSide,
      }));
      highlight.renderOrder = 8;
      this.overlayGroup.add(highlight);
    };
    if (this.hover?.kind === 'face') {
      // Edge-on hover (picked by screen proximity in an ortho pane)
      // reads bolder: stronger fill plus an accent tube outline —
      // WebGL line width is fixed at 1px, so tubes carry the weight,
      // same as the edge highlight above.
      if (this.hover.edgeOn) {
        drawFace(this.hover, ACCENT, 0.45);
        const ring = scene.nodes[this.hover.nodeId]?.mesh.faces[this.hover.index];
        ring?.forEach((a, i) => drawEdge(
          { nodeId: this.hover.nodeId, a, b: ring[(i + 1) % ring.length] },
          ACCENT,
          pxWorld * 2,
        ));
      } else {
        drawFace(this.hover, HOVER, 0.25);
      }
    }
    for (const el of selection.elements) {
      if (el.kind === 'face') drawFace(el, ACCENT, 0.4);
    }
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

  // Raycast faces. Returns {nodeId, faceIndex, point} or null.
  pickFace(ndc) {
    this.raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), this.rig.camera);
    const hits = this.raycaster.intersectObjects(this.pickMeshes, false);
    // In Solids/Wireframe a mask ghosts through its target, so a click
    // on the ghost selects the mask even though the target's surface
    // is nearer the camera. Rendered panes never contain mask meshes.
    const hit = (this.renderMode !== 'rendered'
      && hits.find((h) => isMask(this.store.scene, h.object.userData.nodeId)))
      || hits[0];
    if (!hit) return null;
    return {
      nodeId: hit.object.userData.nodeId,
      faceIndex: hit.object.geometry.userData.triangleFaceIds[hit.faceIndex],
      point: hit.point,
    };
  }

  // Edge-on face near the cursor (Face mode, ortho panes): a face
  // perpendicular to the image plane projects to a sliver a raycast
  // can't hit, so project every pickable face to screen space and
  // take the nearest edge-on one within a few pixels. Returns
  // {nodeId, faceIndex, point, edgeOn:true} or null.
  pickEdgeOnFace(px, py) {
    if (!this.rig.isOrtho) return null;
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
    const hit = pickEdgeOnFace(candidates, px, py);
    return hit
      ? {
        nodeId: hit.nodeId, faceIndex: hit.index, point: hit.point, edgeOn: true,
      }
      : null;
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
    return Object.values(this.store.scene.nodes)
      .filter((n) => n.kind === 'object').map((n) => n.id);
  }

  // Nearest active-object vertex within `thresholdPx` of the cursor,
  // screen-space. Only the active objects are considered, so a
  // neighbouring object's coincident corner can never win the click.
  // Near-ties (e.g. front/back corners coincident in an ortho view) go to
  // the vertex closest to the camera, so you grab the one you can see.
  pickVertex(px, py, thresholdPx = 12) {
    let best = null;
    const cameraPos = this.rig.camera.position;
    for (const nodeId of this.activeVertexObjectIds()) {
      this.worldVertices(nodeId).forEach((p, index) => {
        const s = this.project(p);
        const dist = Math.hypot(s.x - px, s.y - py);
        const camDist = p.distanceTo(cameraPos);
        const better = !best || dist < best.dist - 2
          || (Math.abs(dist - best.dist) <= 2 && camDist < best.camDist);
        if (dist < thresholdPx && better) {
          best = { nodeId, index, dist, camDist, point: p };
        }
      });
    }
    return best;
  }

  // Nearest edge within `thresholdPx`, screen-space point-to-segment.
  pickEdge(px, py, thresholdPx = 10) {
    let best = null;
    for (const nodeId of this.pickableObjectIds()) {
      const verts = this.worldVertices(nodeId);
      const screen = verts.map((p) => this.project(p));
      for (const [a, b] of edgesOf(this.store.scene.nodes[nodeId].mesh)) {
        const p = screen[a];
        const q = screen[b];
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        const lengthSq = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((px - p.x) * dx + (py - p.y) * dy) / lengthSq));
        const dist = Math.hypot(px - (p.x + t * dx), py - (p.y + t * dy));
        const midpoint = verts[a].clone().add(verts[b]).multiplyScalar(0.5);
        const camDist = midpoint.distanceTo(this.rig.camera.position);
        const better = !best || dist < best.dist - 2
          || (Math.abs(dist - best.dist) <= 2 && camDist < best.camDist);
        if (dist < thresholdPx && better) {
          best = { nodeId, a, b, dist, camDist, midpoint };
        }
      }
    }
    return best;
  }

  // Marquee selection in this pane: project candidate points to
  // pane pixels and keep those inside `rect` (marquee.js). Vertex
  // mode deliberately considers ALL pickable objects, not just the
  // active ones — a marquee is an explicit sweep (e.g. all 8 corners
  // of a cube with nothing selected yet); the owners become the
  // active objects once selected. Edge = midpoint inside, Face =
  // centroid inside, Object = mesh centroid inside (reference
  // planes by their origin, when pickable in this pane).
  // Returns { elements } or { nodeIds } for the store.
  marqueeSelect(rect, mode) {
    const { scene } = this.store;
    if (mode === 'object') {
      const candidates = [];
      for (const nodeId of this.pickableObjectIds()) {
        const verts = this.worldVertices(nodeId);
        const centroid = verts.reduce(
          (acc, p) => acc.add(p), new THREE.Vector3(),
        ).multiplyScalar(1 / Math.max(verts.length, 1));
        candidates.push({ nodeId, ...this.project(centroid) });
      }
      for (const node of Object.values(scene.nodes)) {
        if (node.kind !== 'reference') continue;
        if (!isReferencePickable(node, {
          mode, perspective: !this.rig.isOrtho,
        })) continue;
        const matrix = new THREE.Matrix4()
          .fromArray(worldMatrix(scene, node.id));
        const origin = new THREE.Vector3().applyMatrix4(matrix);
        candidates.push({ nodeId: node.id, ...this.project(origin) });
      }
      return { nodeIds: candidatesInRect(candidates, rect).map((c) => c.nodeId) };
    }
    const candidates = [];
    for (const nodeId of this.pickableObjectIds()) {
      const node = scene.nodes[nodeId];
      const verts = this.worldVertices(nodeId);
      const screen = verts.map((p) => this.project(p));
      if (mode === 'vertex') {
        screen.forEach((point, index) => candidates.push({
          element: { kind: 'vertex', nodeId, index }, ...point,
        }));
      } else if (mode === 'edge') {
        for (const [a, b] of edgesOf(node.mesh)) {
          candidates.push({
            element: { kind: 'edge', nodeId, a, b },
            x: (screen[a].x + screen[b].x) / 2,
            y: (screen[a].y + screen[b].y) / 2,
            behind: screen[a].behind && screen[b].behind,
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
          });
        });
      }
    }
    return { elements: candidatesInRect(candidates, rect).map((c) => c.element) };
  }

  // World-space bounds of everything (for Frame), reference plane
  // corners included so framing shows the blueprint too.
  sceneBounds() {
    const box = new THREE.Box3();
    for (const nodeId of this.objectIds()) {
      this.worldVertices(nodeId).forEach((p) => box.expandByPoint(p));
    }
    for (const node of Object.values(this.store.scene.nodes)) {
      if (node.kind !== 'reference' || !node.visible) continue;
      const matrix = new THREE.Matrix4().fromArray(worldMatrix(this.store.scene, node.id));
      const w = node.width / 2;
      const h = referenceHeight(node) / 2;
      for (const [x, y] of [[-w, -h], [w, -h], [w, h], [-w, h]]) {
        box.expandByPoint(new THREE.Vector3(x, y, 0).applyMatrix4(matrix));
      }
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2, 1));
    return box;
  }
}
