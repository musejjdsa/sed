// Minimal 4x4 matrix math for the pure model layer (no Three.js, no DOM).
// Matrices are plain 16-element arrays in column-major order, matching
// Three.js / WebGL convention: elements[col * 4 + row].
// Rotation uses XYZ Euler order, R = Rx * Ry * Rz, matching
// THREE.Euler's default 'XYZ' so model transforms render identically.

export const DEG = Math.PI / 180;

export const identity = () => [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

// Compose a matrix from position [x,y,z], XYZ Euler rotation in
// degrees and optional per-axis scale (library instances carry
// scale on their group; ordinary nodes bake scale into vertices
// and pass none).
export const compose = (position = [0, 0, 0], rotationDeg = [0, 0, 0], scale = null) => {
  const [x, y, z] = rotationDeg.map((d) => d * DEG);
  const cx = Math.cos(x), sx = Math.sin(x);
  const cy = Math.cos(y), sy = Math.sin(y);
  const cz = Math.cos(z), sz = Math.sin(z);
  // R = Rx * Ry * Rz, written out column by column.
  const [sxScale, syScale, szScale] = scale ?? [1, 1, 1];
  return [
    cy * cz * sxScale, (cx * sz + sx * sy * cz) * sxScale,
    (sx * sz - cx * sy * cz) * sxScale, 0,
    -cy * sz * syScale, (cx * cz - sx * sy * sz) * syScale,
    (sx * cz + cx * sy * sz) * syScale, 0,
    sy * szScale, -sx * cy * szScale, cx * cy * szScale, 0,
    position[0], position[1], position[2], 1,
  ];
};

// Returns a * b (apply b first, then a).
export const multiply = (a, b) => {
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
};

// General inverse (adjugate method). Throws on a singular matrix.
export const invert = (m) => {
  const [a00, a01, a02, a03, a10, a11, a12, a13,
    a20, a21, a22, a23, a30, a31, a32, a33] = m;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-12) throw new Error('Cannot invert a singular matrix');
  det = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * det,
    (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det,
    (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det,
    (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det,
    (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det,
    (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det,
    (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det,
    (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det,
    (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ];
};

// Apply matrix to a point [x,y,z] (with perspective divide, w is 1 here).
export const transformPoint = (m, [x, y, z]) => {
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ];
};

// Apply only the rotational part to a direction vector.
export const transformDirection = (m, [x, y, z]) => [
  m[0] * x + m[4] * y + m[8] * z,
  m[1] * x + m[5] * y + m[9] * z,
  m[2] * x + m[6] * y + m[10] * z,
];

// Split a transform matrix back into position + XYZ Euler
// degrees + per-axis scale (column lengths; assumes no shear —
// library-instance scale composed with rotations stays shear-free
// in the node's own frame).
export const decompose = (m) => {
  const clean = (v) => (Object.is(v, -0) ? 0 : v);
  const position = [m[12], m[13], m[14]].map(clean);
  const scale = [0, 1, 2].map((col) => Math.hypot(
    m[col * 4], m[col * 4 + 1], m[col * 4 + 2],
  ) || 1);
  m = m.map((value, index) => (index < 12
    ? value / scale[Math.floor(index / 4)] : value));
  // From R = Rx*Ry*Rz: m[8] = sin(y); m[9] = -sin(x)cos(y); m[10] = cos(x)cos(y);
  // m[4] = -cos(y)sin(z); m[0] = cos(y)cos(z).
  const sy = Math.max(-1, Math.min(1, m[8]));
  const y = Math.asin(sy);
  let x;
  let z;
  if (Math.abs(Math.cos(y)) > 1e-6) {
    x = Math.atan2(-m[9], m[10]);
    z = Math.atan2(-m[4], m[0]);
  } else {
    // Gimbal lock: fold z into x.
    x = Math.atan2(m[6], m[5]);
    z = 0;
  }
  return { position, rotationDeg: [x / DEG, y / DEG, z / DEG].map(clean), scale };
};
