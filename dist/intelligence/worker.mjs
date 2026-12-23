import { inspect } from './engine.mjs';

self.onmessage = ({ data: { pixels, width, height, options } }) => {
  try {
    const result = inspect(pixels, width, height, options);
    self.postMessage(result, [result.ink.buffer, result.paper.buffer]);
  } catch {
    self.postMessage({ error: 'Could not inspect this image. Try a simpler sketch.' });
  }
};
