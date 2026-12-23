import { png, readImage } from './exchange.mjs';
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
    throw Error(info?.error?.message || 'Local API returned ' + response.status);
  }
  if (binary) return response.blob();
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

export function decision(id, action) {
  if (!['cancel','accept','discard'].includes(action)) throw Error('Invalid job action.');
  return request('/jobs/' + pathID(id) + '/' + action, null, {});
}

// Server owns feathering. Recheck the hard boundary without feathering a second time.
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

export async function generateLocal({image, mask, feather, prompt, signal, notify, started}) {
  const status = await request('/status', signal);
  const provider = status.provider?.name ?? status.provider;
  if (!['mock','comfyui'].includes(String(provider).toLowerCase()))
    throw Error('Unsupported local provider. Check the server configuration.');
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
    type: mask ? 'edit' : 'generate', inputAssetId, maskAssetId, prompt,
    params: { feather: mask ? feather : 0 },
  });
  const id = pathID(job.id);
  started(id);
  const deadline = Date.now() + 15 * 60 * 1000;
  while (true) {
    signal.throwIfAborted();
    const state = await request('/jobs/' + id, signal);
    if (state.status === 'succeeded') {
      const blob = await request('/assets/' + pathID(state.resultAssetId), signal, undefined, true);
      const candidate = await readImage(blob, image.width, image.height, true);
      return {label, pixels: protectedResult(image, candidate, mask)};
    }
    if (state.status === 'failed' || state.status === 'canceled')
      throw Error(state.error?.message || 'Job ' + state.status);
    if (Date.now() >= deadline) throw Error('Local job timed out.');
    const p = state.progress;
    notify(label + ' · ' + state.status + (p?.total ? ' · Step ' + p.step + ' of ' + p.total : ''));
    await pause(signal);
  }
}
