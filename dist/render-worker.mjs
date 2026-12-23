import { finish } from './engine.mjs';
self.onmessage = ({ data }) => {
  try {
    const pixels = finish(data);
    self.postMessage({ pixels }, [pixels.buffer]);
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};
