import { maskPixels, composite } from './selection.mjs';

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

function surface(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}

export function png(image) {
  const g = surface(image.width, image.height);
  g.putImageData(image, 0, 0);
  return new Promise((resolve, reject) =>
    g.canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error('PNG export failed.'))), 'image/png'),
  );
}

export async function exportPNG(doc, kind) {
  const { width, height } = doc.image;
  const image =
    kind === 'mask'
      ? new ImageData(maskPixels(doc.mask), width, height)
      : kind === 'original'
        ? doc.original
        : doc.image;
  const name = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  download(await png(image), name + '-' + kind + '.png');
}

export async function readImage(file, w, h, exact = false) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 15 * 1024 ** 2)
    throw Error('Choose a PNG, JPEG or WebP up to 15 MB.');
  const img = await createImageBitmap(file);
  try {
    if (img.width * img.height > 32000000) throw Error('Choose an image under 32 megapixels.');
    if (exact && (img.width !== w || img.height !== h))
      throw Error('Result must be ' + w + ' × ' + h + ' pixels. No changes applied.');
    const g = surface(w, h);
    if (!exact) {
      g.fillStyle = 'white';
      g.fillRect(0, 0, w, h);
    }
    const scale = img.width === w && img.height === h ? 1 : Math.min(w / img.width, h / img.height) * 0.94;
    const dw = img.width * scale,
      dh = img.height * scale;
    g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return g.getImageData(0, 0, w, h);
  } finally {
    img.close();
  }
}

export async function applyResult(doc, file) {
  const { width, height } = doc.image;
  const result = await readImage(file, width, height, true);
  const data = composite(doc.image, result, doc.mask, doc.feather);
  if (!data.some((v, i) => v !== doc.image.data[i])) throw Error('The selected pixels did not change.');
  return new ImageData(data, width, height);
}
