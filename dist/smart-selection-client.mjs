import { prepareSteps } from './smart-selection-engine.mjs';
import { runSteps } from './smart-selection-run.mjs';

// One client per immutable image revision. Only the latest job may resolve.
export function createSelector(image) {
  let worker, active, features, closed = false;
  let fallback = typeof Worker === 'undefined';

  function stop() {
    worker?.terminate();
    worker = null;
  }
  function cancel() {
    if (!active) return;
    stop();
    active.reject(new DOMException('Selection superseded', 'AbortError'));
    active = null;
  }
  async function drain(iterator, job) {
    let start = performance.now();
    while (active === job) {
      const step = iterator.next();
      if (step.done) return step.value;
      if (performance.now()-start >= 6) {
        await new Promise(resolve => setTimeout(resolve, 0));
        start = performance.now();
      }
    }
    throw new DOMException('Selection superseded', 'AbortError');
  }
  function finish(job, { result, error, ms }) {
    if (active !== job) return;
    active = null;
    if (error) job.reject(new Error(error));
    else job.resolve({ ...result, ms, fallback });
  }
  async function local(job, options) {
    const start = performance.now();
    try {
      if (!features) {
        const next = await drain(prepareSteps(image.data, image.width, image.height), job);
        if (active !== job) return;
        features = next;
      }
      const result = await drain(runSteps(features, options), job);
      finish(job, { result, ms: performance.now()-start });
    } catch (error) {
      finish(job, { error: error.message });
    }
  }
  function run(options) {
    if (closed) return Promise.reject(new Error('Selector has been disposed.'));
    cancel();
    return new Promise((resolve, reject) => {
      const job = active = { resolve, reject };
      const recover = () => {
        if (active !== job || fallback) return;
        stop();
        fallback = true;
        local(job, options);
      };
      if (fallback) return void local(job, options);
      try {
        const cold = !worker;
        worker ??= new Worker(new URL('./smart-selection-worker.mjs', import.meta.url), { type: 'module' });
        worker.onmessage = event => finish(job, event.data);
        worker.onerror = worker.onmessageerror = recover;
        // Structured clone on first use keeps the Studio buffer intact.
        worker.postMessage({ image: cold ? image : null, options });
      } catch {
        recover();
      }
    });
  }
  return {
    run, cancel,
    dispose() {
      closed = true;
      cancel();
      stop();
      features = image = null;
    },
  };
}
