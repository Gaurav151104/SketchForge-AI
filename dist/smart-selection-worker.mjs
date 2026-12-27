import { prepare, select } from './smart-selection-engine.mjs';

let features;
self.onmessage = ({ data: { image, options } }) => {
  const start = performance.now();
  try {
    if (image) features = prepare(image.data, image.width, image.height);
    const result = select(features, options);
    self.postMessage({ result, ms: performance.now()-start }, [result.mask.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
