// Camera rig: five orthographic views (Front/Right/Rear/Left/Top) plus a
// free perspective camera. Orthographic views are defined by the world axes
// that span the screen: `u` points right, `v` points up, and dragging /
// snapping happen in that plane. Y is up in the world.

import * as THREE from 'three';
import {
  clampOrthoFrustum, clampPerspRadius, orthoFrameFrustumHeight,
  perspectiveFrameRadius, perspClipPlanes,
} from './navigation.js';

const AXIS = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const neg = (v) => v.map((c) => -c);

export const VIEW_DEFS = {
  front: { label: 'Front', key: '1', u: AXIS.x, v: AXIS.y, uAxis: 0, vAxis: 1 },
  right: { label: 'Right', key: '2', u: neg(AXIS.z), v: AXIS.y, uAxis: 2, vAxis: 1 },
  rear: { label: 'Rear', key: '3', u: neg(AXIS.x), v: AXIS.y, uAxis: 0, vAxis: 1 },
  left: { label: 'Left', key: '4', u: AXIS.z, v: AXIS.y, uAxis: 2, vAxis: 1 },
  top: { label: 'Top', key: '5', u: AXIS.x, v: neg(AXIS.z), uAxis: 0, vAxis: 2 },
  perspective: { label: 'Perspective', key: '6' },
};

// Screen-right (u) cross screen-up (v) = direction out of the screen,
// i.e. from the scene toward the camera.
const outOfScreen = (def) => new THREE.Vector3(...def.u)
  .cross(new THREE.Vector3(...def.v));

export class CameraRig {
  constructor() {
    this.view = 'front';
    this.aspect = 1;
    // Orthographic state, shared by all five ortho views.
    this.center = new THREE.Vector3(0, 1, 0);
    this.frustumHeight = 9; // metres visible vertically
    // Perspective orbit state.
    this.orbitTarget = new THREE.Vector3(0, 1, 0);
    this.orbitRadius = 12;
    this.orbitTheta = Math.PI / 5; // azimuth
    this.orbitPhi = Math.PI / 3.2; // polar angle from +Y

    this.orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
    this.perspCamera = new THREE.PerspectiveCamera(45, 1, 0.1, 400);
    this.update();
  }

  get isOrtho() {
    return this.view !== 'perspective';
  }

  get def() {
    return VIEW_DEFS[this.view];
  }

  get camera() {
    return this.isOrtho ? this.orthoCamera : this.perspCamera;
  }

  setView(view) {
    this.view = view;
    this.update();
  }

  setAspect(aspect) {
    this.aspect = aspect;
    this.update();
  }

  update() {
    if (this.isOrtho) {
      const halfH = this.frustumHeight / 2;
      const halfW = halfH * this.aspect;
      Object.assign(this.orthoCamera, {
        left: -halfW, right: halfW, top: halfH, bottom: -halfH,
      });
      const out = outOfScreen(this.def);
      const dist = Math.max(100, this.frustumHeight * 2);
      this.orthoCamera.position.copy(this.center).addScaledVector(out, dist);
      this.orthoCamera.near = Math.max(0.001, dist - this.frustumHeight * 4 - 100);
      this.orthoCamera.far = dist + this.frustumHeight * 4 + 1000;
      this.orthoCamera.up.set(...this.def.v);
      this.orthoCamera.lookAt(this.center);
      this.orthoCamera.updateProjectionMatrix();
    } else {
      const { orbitTarget: t, orbitRadius: r, orbitTheta: th, orbitPhi: ph } = this;
      this.perspCamera.position.set(
        t.x + r * Math.sin(ph) * Math.sin(th),
        t.y + r * Math.cos(ph),
        t.z + r * Math.sin(ph) * Math.cos(th),
      );
      this.perspCamera.aspect = this.aspect;
      Object.assign(this.perspCamera, perspClipPlanes(r));
      this.perspCamera.up.set(0, 1, 0);
      this.perspCamera.lookAt(t);
      this.perspCamera.updateProjectionMatrix();
    }
  }

  // World direction from the scene toward this pane's camera
  // (out of the screen), for orienting a free-standing new face
  // toward the viewer.
  towardCameraDirection() {
    if (this.isOrtho) return outOfScreen(this.def).normalize().toArray();
    return this.perspCamera.position.clone()
      .sub(this.orbitTarget).normalize().toArray();
  }

  // Metres per screen pixel vertically (ortho) — the drag scale factor.
  metresPerPixel(viewportHeightPx) {
    return this.frustumHeight / viewportHeightPx;
  }

  // Convert a screen-pixel drag delta into a world delta in the view plane.
  screenDeltaToWorld(dxPx, dyPx, viewportHeightPx) {
    const scale = this.metresPerPixel(viewportHeightPx);
    const u = new THREE.Vector3(...this.def.u);
    const v = new THREE.Vector3(...this.def.v);
    return u.multiplyScalar(dxPx * scale).addScaledVector(v, -dyPx * scale);
  }

  pan(dxPx, dyPx, viewportHeightPx) {
    if (this.isOrtho) {
      // Dragging right should pull the scene right: centre moves opposite.
      this.center.sub(this.screenDeltaToWorld(dxPx, dyPx, viewportHeightPx));
    } else {
      const scale = (2 * this.orbitRadius * Math.tan(THREE.MathUtils.degToRad(22.5)))
        / viewportHeightPx;
      const right = new THREE.Vector3().setFromMatrixColumn(this.perspCamera.matrix, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(this.perspCamera.matrix, 1);
      this.orbitTarget.addScaledVector(right, -dxPx * scale)
        .addScaledVector(up, dyPx * scale);
    }
    this.update();
  }

  orbit(dxPx, dyPx) {
    this.orbitTheta -= dxPx * 0.005;
    this.orbitPhi = THREE.MathUtils.clamp(this.orbitPhi - dyPx * 0.005, 0.05, Math.PI - 0.05);
    this.update();
  }

  // Zoom by factor (>1 zooms in). For ortho, anchor at an NDC point so the
  // world point under the cursor stays under the cursor.
  zoom(factor, ndc = { x: 0, y: 0 }) {
    if (this.isOrtho) {
      const before = this.frustumHeight;
      this.frustumHeight = clampOrthoFrustum(before / factor);
      const applied = before / this.frustumHeight;
      const halfH = before / 2;
      const shiftU = ndc.x * halfH * this.aspect * (1 - 1 / applied);
      const shiftV = ndc.y * halfH * (1 - 1 / applied);
      this.center
        .addScaledVector(new THREE.Vector3(...this.def.u), shiftU)
        .addScaledVector(new THREE.Vector3(...this.def.v), shiftV);
    } else {
      this.orbitRadius = clampPerspRadius(this.orbitRadius / factor);
    }
    this.update();
  }

  // Fit the camera to a world-space bounding box {min, max} (THREE.Vector3s).
  frame(box) {
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    if (this.isOrtho) {
      this.center.copy(center);
      this.frustumHeight = orthoFrameFrustumHeight(
        size.toArray(), this.def.uAxis, this.def.vAxis, this.aspect,
      );
    } else {
      this.orbitTarget.copy(center);
      // Fit the bounding sphere in whichever FOV is tighter — the large
      // pane can be portrait-shaped, where horizontal FOV is the limit.
      this.orbitRadius = perspectiveFrameRadius(
        size.toArray(), this.aspect, this.perspCamera.fov,
      );
    }
    this.update();
  }
}
