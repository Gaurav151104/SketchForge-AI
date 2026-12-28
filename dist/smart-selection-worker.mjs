import { prepare } from './smart-selection-engine.mjs';
import { runSteps } from './smart-selection-run.mjs';

let features;
self.onmessage = ({ data: { image, options } }) => {
  const start = performance.now();
  try {
    if (image) features = prepare(image.data, image.width, image.height);
    const iterator = runSteps(features, options);
    let step;
    do step = iterator.next(); while (!step.done);
    const result = step.value;
    const transfer = [result.mask.buffer];
    if (result.baseline) transfer.push(result.baseline.mask.buffer);
    self.postMessage({ result, ms: performance.now()-start }, transfer);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
