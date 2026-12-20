// Configurable grid drawn in the current orthographic view plane (through
// the world origin). Lines sit on multiples of the cell size so they match
// the snapping lattice exactly; the two axis lines through the origin are
// coloured by world axis (X red, Y green, Z blue). When zoomed far out the
// drawn step doubles until the line count is sane — lines stay on cell
// multiples, so snapping still aligns with a subset of drawn lines.

import * as THREE from 'three';
import { floorGridSegments } from './floor-grid.js';
import { normalizeGridSettings } from './grid-settings.js';

const lineSegments = (positions, colors, opacity) => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const material = new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity, depthWrite: false,
  });
  return new THREE.LineSegments(geometry, material);
};

// extentScale > 1 builds margin around the frustum so panning can
// reuse this grid until the view leaves the covered rect (see
// grid-coverage.js). The drawn step is still chosen for the frustum
// itself, so line density/major colouring match the visible view.
export const buildGrid = ({
  def, center, frustumHeight, aspect, cell, extentScale = 1, settings = null,
}) => {
  const cfg = normalizeGridSettings(settings);
  const group = new THREE.Group();
  if (!(cell > 0)) return group;
  const u = new THREE.Vector3(...def.u);
  const v = new THREE.Vector3(...def.v);
  const halfH = (frustumHeight / 2) * extentScale;
  const halfW = halfH * aspect;
  const centreU = center.dot(u);
  const centreV = center.dot(v);

  // Drawn step: cell, doubled until at most ~160 lines span the view.
  let step = cell;
  while ((frustumHeight * Math.max(aspect, 1)) / step > 160) step *= 2;
  const majorEvery = Math.max(1, Math.round((cell * cfg.majorEvery) / step));

  const buckets = {
    minor: { positions: [], colors: [], color: new THREE.Color(cfg.minorColor) },
    major: { positions: [], colors: [], color: new THREE.Color(cfg.majorColor) },
  };
  const pushLine = (from, to, kind) => {
    const bucket = buckets[kind];
    bucket.positions.push(from.x, from.y, from.z, to.x, to.y, to.z);
    const { color } = bucket;
    bucket.colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  };
  // Point in the grid plane from (u, v) coordinates. The plane passes
  // through the origin, so the third coordinate is 0.
  const at = (cu, cv) => new THREE.Vector3()
    .addScaledVector(u, cu)
    .addScaledVector(v, cv);

  const firstU = Math.floor((centreU - halfW) / step);
  const lastU = Math.ceil((centreU + halfW) / step);
  const firstV = Math.floor((centreV - halfH) / step);
  const lastV = Math.ceil((centreV + halfH) / step);

  for (let i = firstU; i <= lastU; i += 1) {
    const cu = i * step;
    if (cu === 0 && cfg.showAxes) continue; // axis separate, on top
    pushLine(at(cu, centreV - halfH), at(cu, centreV + halfH),
      i % majorEvery === 0 ? 'major' : 'minor');
  }
  for (let i = firstV; i <= lastV; i += 1) {
    const cv = i * step;
    if (cv === 0 && cfg.showAxes) continue;
    pushLine(at(centreU - halfW, cv), at(centreU + halfW, cv),
      i % majorEvery === 0 ? 'major' : 'minor');
  }
  for (const [kind, opacity] of [
    ['minor', cfg.minorOpacity], ['major', cfg.majorOpacity],
  ]) {
    const bucket = buckets[kind];
    if (bucket.positions.length) {
      group.add(lineSegments(bucket.positions, bucket.colors, opacity));
    }
  }
  if (!cfg.showAxes) return group;

  // Axis lines: u = 0 is the v axis, v = 0 is the u axis.
  const axisPositions = [];
  const axisColors = [];
  const pushAxis = (from, to, axisIndex) => {
    const color = new THREE.Color(cfg.axisColors[axisIndex]);
    axisPositions.push(from.x, from.y, from.z, to.x, to.y, to.z);
    axisColors.push(color.r, color.g, color.b, color.r, color.g, color.b);
  };
  pushAxis(at(0, centreV - halfH), at(0, centreV + halfH), def.vAxis);
  pushAxis(at(centreU - halfW, 0), at(centreU + halfW, 0), def.uAxis);
  group.add(lineSegments(axisPositions, axisColors, cfg.axisOpacity));
  return group;
};

const floorColors = (cfg, spec) => {
  // Spotlight colour override recolours the disc's minor/major
  // lines; axis lines keep their world-axis colours.
  const override = spec?.spotlight && cfg.spotlightColorOverride
    ? cfg.spotlightColor
    : null;
  return {
    minor: new THREE.Color(override ?? cfg.minorColor),
    major: new THREE.Color(override ?? cfg.majorColor),
    'axis-x': new THREE.Color(cfg.axisColors[0]),
    'axis-z': new THREE.Color(cfg.axisColors[2]),
  };
};

// Perspective floor grid: the feathered circular XZ disc from
// floor-grid.js. Per-vertex alpha needs a small shader (stock
// LineBasicMaterial has one opacity for the whole draw); colour
// rides the usual vertex-colour attribute. Depth-tests so solids
// resting on the floor hide the lines beneath them, but never
// writes depth (transparent pass, renderOrder stamped by caller).
export const buildFloorGrid = (spec, cell, settings = null) => {
  const cfg = normalizeGridSettings(settings);
  const colorsByKind = floorColors(cfg, spec);
  const segments = floorGridSegments(spec, cell, cfg);
  const group = new THREE.Group();
  if (!segments.length) return group;
  const positions = [];
  const colors = [];
  const alphas = [];
  for (const segment of segments) {
    const color = colorsByKind[segment.kind];
    positions.push(...segment.from, ...segment.to);
    colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
    alphas.push(segment.alpha[0], segment.alpha[1]);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('alpha', new THREE.Float32BufferAttribute(alphas, 1));
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      attribute float alpha;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = color;
        vAlpha = alpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        gl_FragColor = vec4(vColor, vAlpha);
      }`,
    vertexColors: true,
  });
  group.add(new THREE.LineSegments(geometry, material));
  return group;
};

// Dispose geometries/materials of a removed grid (or any subtree).
export const disposeObject = (object) => {
  object.traverse((child) => {
    child.geometry?.dispose();
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    materials.forEach((m) => m?.dispose());
  });
};
