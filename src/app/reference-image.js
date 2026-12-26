// Loading a reference image file for embedding in the scene: reads a
// JPEG/PNG File, downscales it so neither dimension exceeds 2048px
// (scene JSON embeds the image as a data URL, so unbounded photos
// would bloat every save), and returns { image, aspect, widthPx,
// heightPx }. Images already within the cap keep their original bytes
// — no needless re-encode quality loss. Downscaled images re-encode
// as PNG (from PNG) or JPEG quality 0.9 (from JPEG).

import { cropSourceRect } from '../model/reference.js';

const MAX_DIMENSION = 2048;

const readAsDataUrl = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.addEventListener('load', () => resolve(reader.result));
  reader.addEventListener('error', () => reject(new Error('Could not read that file')));
  reader.readAsDataURL(file);
});

const loadImageElement = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.addEventListener('load', () => resolve(img));
  img.addEventListener('error', () => reject(new Error('That file is not a readable image')));
  img.src = src;
});

export const loadReferenceImageFile = async (file) => {
  if (!file) throw new Error('No file chosen');
  const original = await readAsDataUrl(file);
  const img = await loadImageElement(original);
  const { naturalWidth: widthPx, naturalHeight: heightPx } = img;
  if (!widthPx || !heightPx) throw new Error('That file is not a readable image');
  const aspect = widthPx / heightPx;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(widthPx, heightPx));
  if (scale === 1) return { image: original, aspect, widthPx, heightPx };
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(widthPx * scale);
  canvas.height = Math.round(heightPx * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const image = file.type === 'image/png'
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL('image/jpeg', 0.9);
  return { image, aspect, widthPx: canvas.width, heightPx: canvas.height };
};

// Bake a pending crop: draw only the cropped source rectangle to a
// new canvas, dropping every pixel outside it. `crop` is in display
// fractions; flips map it back to image coordinates. Returns the
// same shape as loadReferenceImageFile.
export const cropReferenceImage = async (node) => {
  const img = await loadImageElement(node.image);
  const rect = cropSourceRect(
    node.crop, node.flipH, node.flipV, img.naturalWidth, img.naturalHeight,
  );
  const canvas = document.createElement('canvas');
  canvas.width = rect.width;
  canvas.height = rect.height;
  canvas.getContext('2d').drawImage(
    img, rect.x, rect.y, rect.width, rect.height,
    0, 0, rect.width, rect.height,
  );
  const image = node.image.startsWith('data:image/png')
    ? canvas.toDataURL('image/png')
    : canvas.toDataURL('image/jpeg', 0.9);
  return {
    image, aspect: rect.width / rect.height,
    widthPx: rect.width, heightPx: rect.height,
  };
};
