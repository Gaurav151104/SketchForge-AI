// Keep inference off the UI thread. The caller serializes local renders.
let worker;
export function render(image, mask, material, color) {
  return new Promise((resolve, reject) => {
    worker ??= new Worker(new URL('./render-worker.mjs', import.meta.url), { type: 'module' });
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      reject(Error('Renderer unavailable. Please try again.'));
    };
    worker.onmessage = ({ data }) => {
      if (data.error) reject(Error(data.error));
      else resolve(new ImageData(data.pixels, image.width, image.height));
    };
    // Do not transfer the live source or the saved selection.
    worker.postMessage({ data: image.data, w: image.width, h: image.height, mask, material, color });
  });
}
