import { surface } from './materials.mjs';
let base;
self.onmessage = ({ data }) => {
  try {
    if (data.image) base = surface(data.image, data.mask);
    const { pixels, changed } = base.render(data.recipe);
    self.postMessage({ pixels, changed, bounds: base.bounds }, [pixels.buffer]);
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
