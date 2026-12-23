import { png, readImage, applyResult } from './exchange.mjs';
import { composite, maskPixels } from './selection.mjs';
import { finish } from './engine.mjs';

const api = 'http://127.0.0.1:8787/api';
const pathID = id => {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))
    throw Error('Invalid local API response. Check the job or asset ID.');
  return id;
};

export async function request(path, signal, body, binary = false) {
  const form = body instanceof FormData;
  const response = await fetch(api + path, {
    method: body === undefined ? 'GET' : 'POST',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(10000),
    redirect: 'error', credentials: 'omit', cache: 'no-store',
    headers: form || !body ? {} : { 'Content-Type': 'application/json' },
    body: form ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    const info = await response.json().catch(() => null);
    const error = Error(info?.error?.message || 'Local API returned ' + response.status);
    error.status = response.status;
    error.code = info?.error?.code;
    throw error;
  }
  if (binary) return response.blob();
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

export function decision(id, action) {
  if (!['cancel','accept','discard'].includes(action)) throw Error('Invalid job action.');
  const path = '/jobs/' + pathID(id);
  return request(path + '/' + action, null, {}).catch(async error => {
    // Completion can win the race between pressing Cancel and the API receiving it.
    if (action !== 'cancel' || error.status !== 409 || error.code !== 'JOB_FINISHED') throw error;
    const job = await request(path, null);
    if (job.status === 'succeeded' && !job.decision) return decision(id, 'discard');
    if (['failed', 'canceled'].includes(job.status) || job.decision === 'discarded') return job;
    throw error;
  });
}

// Offline previews have already applied feathering. Enforce the hard boundary again.
export function protectedResult(base, candidate, mask) {
  if (candidate.width !== base.width || candidate.height !== base.height ||
      candidate.data.length !== base.data.length) throw Error('Result dimensions changed.');
  const out = mask ? composite(base, candidate, mask, 0) : candidate.data.slice();
  if (!out.some((value, i) => value !== base.data[i])) throw Error('No pixels changed. Try another setting.');
  return out;
}

export function demoPixels(image, mask, color) {
  return finish({ data: image.data, w: image.width, h: image.height, mask,
    material: mask ? 'tint' : 'satin', color });
}

function pause(signal) {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, 1000);
    signal.addEventListener('abort', stop, { once: true });
  });
}

export function progressText(state) {
  if (state.status === 'retrying') return 'Retrying…';
  if (state.position) return 'Queue position ' + state.position;
  if (Number.isFinite(state.progress)) return Math.round(state.progress * 100) + '%';
  return state.status;
}

// Native EventSource handles replay. Fall back to job snapshots if the stream ends
// without a terminal event (including 204), stalls, or cannot be opened.
export function watchJob(id, signal, notify, Stream = globalThis.EventSource) {
  const path = '/jobs/' + pathID(id);
  return new Promise((resolve, reject) => {
    let stream, fallback, done = false, polling = false;
    const finish = (state, error) => {
      if (done) return;
      done = true;
      stream?.close();
      clearTimeout(fallback);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(state);
    };
    const abort = () => finish(null, signal.reason);
    // The server times each attempt. Queue waits and retries can exceed one attempt.
    // Silent streams fall back to polling with bounded HTTP requests.
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, {once:true});
    function receive(state) {
      if (done) return;
      if (['succeeded','failed','canceled'].includes(state.status)) return finish(state);
      notify(progressText(state));
    }
    async function poll() {
      if (polling || done) return;
      polling = true;
      stream?.close();
      clearTimeout(fallback);
      try {
        while (!done) {
          receive(await request(path, signal));
          if (!done) await pause(signal);
        }
      } catch (err) { finish(null, err); }
    }
    if (!Stream) return poll();
    try { stream = new Stream(api + path + '/events'); }
    catch { return poll(); }
    function arm() {
      clearTimeout(fallback);
      fallback = setTimeout(poll, 20000);
    }
    arm();
    stream.onerror = () => { if (stream.readyState === 2) poll(); };
    for (const status of ['queued','position','started','progress','retrying','requeued','succeeded','failed','canceled']) {
      stream.addEventListener(status, event => {
        if (done || polling) return;
        try {
          const data = JSON.parse(event.data);
          if (data.jobId && data.jobId !== id) return poll();
          arm();
          receive({...data,status});
        } catch { poll(); }
      });
    }
  });
}

export async function generateLocal({image, mask, feather, prompt, params, signal, notify, started, clientRef, terminal}) {
  const status = await request('/status', signal);
  const provider = status.provider?.name ?? status.provider;
  if (!['mock','comfyui'].includes(String(provider).toLowerCase()))
    throw Error('Unsupported local provider. Check the server configuration.');
  if (status.provider.ok !== true) throw Error(status.provider.detail || 'Provider is unavailable.');
  if (status.provider.capabilities?.local !== true) throw Error('Choose a local provider before sending artwork.');
  if (status.provider.capabilities[mask ? 'edit' : 'generate'] === false) throw Error('Provider does not support this job.');
  const label = String(provider).toLowerCase() === 'mock' ? 'Mock · no AI' : 'ComfyUI';
  const upload = async (frame, kind) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', await png(frame), kind + '.png');
    return pathID((await request('/assets', signal, form)).id);
  };
  notify(label + ' · Sending canvas to local server');
  const inputAssetId = await upload(image, 'sketch');
  const maskAssetId = mask ? await upload(new ImageData(maskPixels(mask), image.width, image.height), 'mask') : undefined;
  signal.throwIfAborted();
  // Let creation return its ID even if Cancel is pressed while the request is in flight.
  const job = await request('/jobs', null, {
    type: mask ? 'edit' : 'generate', inputAssetId, maskAssetId, prompt, params,
    clientRef,
  });
  const id = pathID(job.id);
  started(id);
  const state = await watchJob(id, signal, text => notify(label + ' · ' + text));
  terminal?.(state.status);
  if (state.status !== 'succeeded') throw Error(state.error?.message || 'Job ' + state.status);
  const asset = state.resultAssetId ?? /^\/api\/assets\/([a-zA-Z0-9_-]+)$/.exec(state.resultUrl)?.[1];
  const blob = await request('/assets/' + pathID(asset), signal, undefined, true);
  if (mask) {
    const edited = await applyResult({image,mask,feather}, blob);
    return {label,pixels:edited.data};
  }
  const candidate = await readImage(blob, image.width, image.height, true);
  return {label,pixels:protectedResult(image,candidate,null)};
}
