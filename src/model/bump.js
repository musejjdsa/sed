// Procedural bump / relief presets for materials.
//
// A material may carry `bump: { preset, strength, scale }` (or
// null). The preset names a tileable heightfield generated here
// from deterministic periodic noise — no image is stored in the
// scene, so a bump costs a few bytes of JSON and travels with
// library items for free. `strength` is 0..1 (0 = flat), `scale`
// multiplies the repeat count over the same world-space planar
// UVs image textures use (textures.js), so relief works on an
// untextured material too and lines up across coplanar
// neighbours. A per-face texture transform applies to the bump
// exactly as it does to the image, since both share the UVs.
//
// Rendering: Rendered panes only (MeshStandardMaterial bumpMap).
// Solids panes are unlit flat colour, so relief has nothing to
// shade there; Wireframe stays outline-only.
//
// GLB export: glTF has no bump map, so the heightfield is
// converted to a tangent-space normal map PNG (below) and
// exported as normalTexture, with KHR_texture_transform carrying
// a non-1 scale.
//
// 'custom' (user-supplied bump image) is reserved in the UI but
// disabled for now; normalize drops it like any unknown preset.

export const BUMP_PRESETS = Object.freeze([
  {
    id: 'orange-peel', label: 'Orange Peel',
    description: 'Fine dimpled stipple, like painted drywall',
    defaultStrength: 0.35, defaultScale: 6,
  },
  {
    id: 'fine-grain', label: 'Fine Grain',
    description: 'Subtle sand-like grain',
    defaultStrength: 0.25, defaultScale: 4,
  },
  {
    id: 'coarse-grain', label: 'Coarse Grain',
    description: 'Rougher, larger grain',
    defaultStrength: 0.5, defaultScale: 2,
  },
  {
    id: 'brushed', label: 'Brushed',
    description: 'Directional brushed-metal streaks',
    defaultStrength: 0.3, defaultScale: 3,
  },
  {
    id: 'canvas', label: 'Canvas / Woven',
    description: 'Over-under woven threads',
    defaultStrength: 0.45, defaultScale: 8,
  },
  {
    id: 'leather', label: 'Leather',
    description: 'Pebbled cells with creased seams',
    defaultStrength: 0.5, defaultScale: 4,
  },
  {
    id: 'concrete', label: 'Concrete',
    description: 'Blotchy cast surface with small pits',
    defaultStrength: 0.6, defaultScale: 2,
  },
  {
    id: 'diamond-plate', label: 'Diamond Plate',
    description: 'Raised tread bars on a flat base',
    defaultStrength: 0.8, defaultScale: 3,
  },
]);

export const bumpPreset = (id) => (
  BUMP_PRESETS.find((preset) => preset.id === id) ?? null
);

const clamp = (value, min, max, fallback) => (Number.isFinite(value)
  ? Math.min(max, Math.max(min, value))
  : fallback);

// Material bump: { preset, strength, scale } or null. Unknown
// presets (including the reserved 'custom') normalize to null,
// so a crafted scene cannot smuggle anything through here.
export const normalizeMaterialBump = (raw) => {
  const preset = bumpPreset(raw?.preset);
  if (!preset) return null;
  return {
    preset: preset.id,
    strength: clamp(raw.strength, 0, 1, preset.defaultStrength),
    scale: clamp(raw.scale, 0.1, 24, preset.defaultScale),
  };
};

export const defaultMaterialBump = (presetId) => {
  const preset = bumpPreset(presetId);
  return preset
    ? {
      preset: preset.id,
      strength: preset.defaultStrength,
      scale: preset.defaultScale,
    }
    : null;
};

// --- Tileable heightfield generation ----------------------------------
//
// Every pattern is a pure function of (u, v) in [0, 1) and
// periodic in both axes, so the generated texture tiles
// seamlessly at any repeat. Deterministic integer hashing keeps
// the same preset identical across sessions, panes and exports.

const hash2 = (x, y, seed = 0) => {
  let h = Math.imul(x | 0, 374761393)
    ^ Math.imul(y | 0, 668265263)
    ^ Math.imul(seed | 0, 974634211);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

const smooth = (t) => t * t * (3 - 2 * t);
const fract = (value) => value - Math.floor(value);
const clamp01 = (value) => Math.min(1, Math.max(0, value));
const smoothstep = (edge0, edge1, value) => {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return smooth(t);
};

// Periodic value noise: lattice periods px/py wrap, so the
// result tiles. Anisotropic periods give brushed streaks.
const valueNoise = (u, v, periodX, periodY, seed = 0) => {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smooth(x - x0);
  const ty = smooth(y - y0);
  const at = (cx, cy) => hash2(
    ((cx % periodX) + periodX) % periodX,
    ((cy % periodY) + periodY) % periodY,
    seed,
  );
  const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
  const bottom = at(x0, y0 + 1)
    + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
  return top + (bottom - top) * ty;
};

const fbm = (u, v, period, octaves, seed = 0) => {
  let sum = 0;
  let amplitude = 0.5;
  let total = 0;
  let p = period;
  for (let octave = 0; octave < octaves; octave += 1) {
    sum += amplitude * valueNoise(u, v, p, p, seed + octave * 17);
    total += amplitude;
    amplitude *= 0.5;
    p *= 2;
  }
  return sum / total;
};

// Periodic cellular (Worley) distances F1/F2 in uv units, with
// one jittered point per cell. Neighbour cells wrap, so the
// pattern tiles.
const cellular = (u, v, cells, seed = 0) => {
  const x = u * cells;
  const y = v * cells;
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let f1 = Infinity;
  let f2 = Infinity;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const cellX = cx + dx;
      const cellY = cy + dy;
      const wrappedX = ((cellX % cells) + cells) % cells;
      const wrappedY = ((cellY % cells) + cells) % cells;
      const px = cellX + 0.15 + 0.7 * hash2(wrappedX, wrappedY, seed);
      const py = cellY + 0.15 + 0.7 * hash2(wrappedX, wrappedY, seed + 101);
      const distance = Math.hypot(x - px, y - py) / cells;
      if (distance < f1) {
        f2 = f1;
        f1 = distance;
      } else if (distance < f2) {
        f2 = distance;
      }
    }
  }
  return { f1, f2 };
};

const PATTERNS = {
  // Domed stipple cells with a whisper of fine noise.
  'orange-peel': (u, v) => {
    const { f1 } = cellular(u, v, 24, 3);
    const dome = clamp01(1 - (f1 * 24 / 0.62) ** 2);
    return 0.82 * smooth(dome) + 0.18 * fbm(u, v, 48, 2, 7);
  },
  'fine-grain': (u, v) => fbm(u, v, 56, 3, 11),
  'coarse-grain': (u, v) => fbm(u, v, 10, 4, 13),
  // Streaks run along u: rapid variation across v, slow along u.
  brushed: (u, v) => (
    0.7 * valueNoise(u, v, 3, 110, 19)
    + 0.3 * valueNoise(u, v, 12, 180, 23)
  ),
  // Over-under weave: alternate threads ride on top.
  canvas: (u, v) => {
    const threads = 28;
    const x = u * threads;
    const y = v * threads;
    const over = (Math.floor(x) + Math.floor(y)) % 2 === 0;
    const alongX = Math.sin(Math.PI * fract(y)) ** 1.5;
    const alongY = Math.sin(Math.PI * fract(x)) ** 1.5;
    const thread = over ? alongX : alongY;
    return 0.25 + 0.65 * thread
      + 0.1 * fbm(u, v, 64, 2, 29);
  },
  // Raised pebbled cells, dark creases where cells meet.
  leather: (u, v) => {
    const { f1, f2 } = cellular(u, v, 11, 31);
    const crease = smoothstep(0, 0.09, (f2 - f1) * 11);
    const dome = clamp01(1 - (f1 * 11 / 0.85) ** 2);
    return crease * (0.45 + 0.45 * smooth(dome))
      + 0.1 * fbm(u, v, 48, 2, 37);
  },
  concrete: (u, v) => {
    const { f1 } = cellular(u, v, 26, 41);
    const pit = smoothstep(0.16, 0.02, f1 * 26);
    return clamp01(
      0.78 * fbm(u, v, 6, 4, 43)
      + 0.22 * fbm(u, v, 40, 2, 47)
      - 0.35 * pit,
    );
  },
  // Alternating diagonal tread bars with bevelled edges on a
  // low base. 4x4 bars per tile, direction flips checkerboard.
  'diamond-plate': (u, v) => {
    const cells = 4;
    const x = u * cells;
    const y = v * cells;
    const flip = (Math.floor(x) + Math.floor(y)) % 2 === 0 ? 1 : -1;
    const lx = fract(x) - 0.5;
    const ly = fract(y) - 0.5;
    const angle = flip * 0.61; // ~35 degrees
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    const bar = smoothstep(0.36, 0.28, Math.abs(rx))
      * smoothstep(0.13, 0.07, Math.abs(ry));
    return 0.12 + 0.88 * bar;
  },
};

// Height 0..1 at tile coordinates (u, v); periodic in both.
export const bumpHeightAt = (presetId, u, v) => {
  const pattern = PATTERNS[presetId];
  if (!pattern) return 0.5;
  return clamp01(pattern(fract(u), fract(v)));
};

export const BUMP_TEXTURE_SIZE = 256;

// Grayscale heightfield, row 0 = v 0 (bottom), matching a
// THREE.DataTexture with flipY off. Contrast is stretched to
// the full range so every preset reads at the same strength.
const heightfieldCache = new Map();

export const generateBumpHeightfield = (
  presetId, size = BUMP_TEXTURE_SIZE,
) => {
  const cacheKey = `${presetId}|${size}`;
  const cached = heightfieldCache.get(cacheKey);
  if (cached) return cached;
  const heights = new Float32Array(size * size);
  let min = Infinity;
  let max = -Infinity;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const height = bumpHeightAt(
        presetId, (x + 0.5) / size, (y + 0.5) / size,
      );
      heights[y * size + x] = height;
      if (height < min) min = height;
      if (height > max) max = height;
    }
  }
  const range = max - min || 1;
  const bytes = new Uint8Array(size * size);
  for (let i = 0; i < heights.length; i += 1) {
    bytes[i] = Math.round((heights[i] - min) / range * 255);
  }
  heightfieldCache.set(cacheKey, bytes);
  return bytes;
};

// --- Heightfield -> tangent-space normal map PNG (for GLB) ------------
//
// Minimal PNG writer: RGB, stored (uncompressed) DEFLATE blocks
// inside a zlib stream. A 256px normal map is ~197KB stored —
// acceptable for an export, and it keeps the exporter pure and
// dependency-free like the rest of the model layer.

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const adler32 = (bytes) => {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
};

const pngChunk = (type, data) => {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set([...type].map((char) => char.charCodeAt(0)), 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
};

const zlibStored = (bytes) => {
  const blocks = [];
  let offset = 0;
  do {
    const length = Math.min(65535, bytes.length - offset);
    const last = offset + length >= bytes.length;
    const block = new Uint8Array(5 + length);
    block[0] = last ? 1 : 0;
    block[1] = length & 0xff;
    block[2] = (length >> 8) & 0xff;
    const complement = 0xffff ^ length;
    block[3] = complement & 0xff;
    block[4] = (complement >> 8) & 0xff;
    block.set(bytes.subarray(offset, offset + length), 5);
    blocks.push(block);
    offset += length;
  } while (offset < bytes.length);
  const total = 2 + blocks.reduce((sum, block) => sum + block.length, 0) + 4;
  const stream = new Uint8Array(total);
  stream[0] = 0x78;
  stream[1] = 0x01;
  let at = 2;
  for (const block of blocks) {
    stream.set(block, at);
    at += block.length;
  }
  new DataView(stream.buffer).setUint32(at, adler32(bytes));
  return stream;
};

// Normal-map PNG bytes for a bump preset at a strength. Rows
// are written top-first (v = 1 at the top) as PNG/glTF expect;
// gradients wrap so the map tiles like the heightfield.
export const bumpNormalPngBytes = (
  presetId, strength = 0.35, size = BUMP_TEXTURE_SIZE,
) => {
  const heights = generateBumpHeightfield(presetId, size);
  const at = (x, y) => heights[
    (((y % size) + size) % size) * size
    + (((x % size) + size) % size)
  ] / 255;
  const gain = clamp(strength, 0, 1, 0.35) * 4;
  const raw = new Uint8Array(size * (1 + size * 3));
  for (let row = 0; row < size; row += 1) {
    const y = size - 1 - row; // PNG top row is v = 1
    const line = row * (1 + size * 3);
    raw[line] = 0; // filter: none
    for (let x = 0; x < size; x += 1) {
      const dx = (at(x + 1, y) - at(x - 1, y)) / 2;
      const dy = (at(x, y + 1) - at(x, y - 1)) / 2;
      const nx = -dx * gain;
      const ny = -dy * gain;
      const length = Math.hypot(nx, ny, 1);
      const at3 = line + 1 + x * 3;
      raw[at3] = Math.round((nx / length * 0.5 + 0.5) * 255);
      raw[at3 + 1] = Math.round((ny / length * 0.5 + 0.5) * 255);
      raw[at3 + 2] = Math.round((1 / length * 0.5 + 0.5) * 255);
    }
  }
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, size);
  headerView.setUint32(4, size);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type RGB
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    signature,
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlibStored(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const png = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    png.set(chunk, offset);
    offset += chunk.length;
  }
  return png;
};
