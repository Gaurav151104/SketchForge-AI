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

// The local server may restart or stall. Retry what can safely be repeated for this long.
export const RECOVERY_MS = 120000;
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

// Network failures, timeouts and temporary server errors. Never a user abort.
export function transient(error) {
  if (!error || error.name === 'AbortError') return false;
  if (error.status) return RETRY_STATUS.has(error.status);
  return error.name === 'TypeError' || error.name === 'TimeoutError';
}

export const reconnecting = ms => 'Reconnecting to local server… ' + Math.round(ms / 1000) + ' s';

// Repeats task while it fails transiently, for at most `limit` ms of continuous failure.
export async function recover(task, {signal, notify, limit = RECOVERY_MS} = {}) {
  let since = null;
  for (;;) {
    try { return await task(); }
    catch (error) {
      if (signal?.aborted || !transient(error)) throw error;
      since ??= Date.now();
      const waited = Date.now() - since;
      if (waited >= limit) {
        const lost = Error('The local server stopped responding for ' + Math.round(limit / 1000) + ' seconds.');
        lost.code = 'SERVER_UNREACHABLE';
        lost.cause = error;
        throw lost;
      }
      notify?.(reconnecting(waited));
      await pause(signal, Math.min(waited < 10000 ? 1000 : 2000, limit - waited));
    }
  }
}

// Decisions that could not reach the server: sent again until it answers, also after a reload.
// Each decision has its own localStorage key, so studio tabs add and remove entries
// without rewriting each other's. 'cancel-request' cancels by requestId when the reply
// to POST /jobs was lost, so the job ID is unknown.
const PENDING_PREFIX = 'sketchforge.pendingJobDecision:';
const ACTIONS = ['cancel', 'discard', 'cancel-request'];
const memory = new Map(); // used when localStorage is unavailable
const storage = () => { try { return globalThis.localStorage ?? null; } catch { return null; } };
function readPending() {
  const store = storage();
  if (!store) return [...memory];
  const entries = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key?.startsWith(PENDING_PREFIX)) continue;
      const id = key.slice(PENDING_PREFIX.length), action = store.getItem(key);
      if (/^[a-zA-Z0-9_-]{1,128}$/.test(id) && ACTIONS.includes(action)) entries.push([id, action]);
      else { store.removeItem(key); i--; }
    }
  } catch { return [...memory]; }
  return entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}
function writePending(id, action) {
  try { const store = storage(); if (store) return store.setItem(PENDING_PREFIX + id, action); } catch {}
  memory.set(id, action);
}
// Removes the entry only if it still holds what was sent, so a newer decision for the
// same job, written meanwhile by this or another tab, survives.
function clearPending(id, action) {
  memory.get(id) === action && memory.delete(id);
  try {
    const store = storage();
    if (store?.getItem(PENDING_PREFIX + id) === action) store.removeItem(PENDING_PREFIX + id);
  } catch {}
}
let flushTimer = null, flushing = null;
function scheduleFlush(ms = 5000) {
  if (flushTimer || !readPending().length) return;
  flushTimer = setTimeout(() => { flushTimer = null; flushPending(); }, ms);
  flushTimer.unref?.();
}

export const pendingDecisions = () => readPending();

export function settleLater(id, action) {
  if (!ACTIONS.includes(action)) throw Error('Invalid job action.');
  writePending(pathID(id), action);
  scheduleFlush();
}

// Cancels whatever POST /jobs with this requestId did, or blocks it if it has not arrived.
export const cancelRequest = requestId =>
  request('/jobs/requests/' + pathID(requestId) + '/cancel', null, {});

export function flushPending() {
  clearTimeout(flushTimer);
  flushTimer = null;
  flushing ??= (async () => {
    for (const [id, action] of readPending()) {
      try {
        await (action === 'cancel-request' ? cancelRequest(id) : decision(id, action));
        clearPending(id, action);
      } catch (error) {
        // Unknown, accepted or already discarded jobs need nothing more.
        if (!transient(error)) clearPending(id, action);
      }
    }
    flushing = null;
    scheduleFlush();
  })();
  return flushing;
}
scheduleFlush(1000);
// Another tab may queue a decision and close before sending it.
globalThis.addEventListener?.('storage', event => {
  if (event.key?.startsWith(PENDING_PREFIX) && event.newValue) scheduleFlush();
});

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

function pause(signal, ms = 1000) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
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
          // An outage of up to RECOVERY_MS is bridged; the server keeps or resumes the job.
          receive(await recover(() => request(path, signal), {signal, notify}));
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
    // A dropped stream switches to snapshots at once, so one clock times the whole outage.
    stream.onerror = () => poll();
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
  const say = text => notify(label + ' · ' + text);
  // The server answered /status, so later failures are treated as an outage and retried.
  // Uploads are stored by content, so resending one never duplicates it.
  const upload = async (frame, kind) => {
    const form = new FormData();
    form.append('kind', kind);
    form.append('file', await png(frame), kind + '.png');
    return pathID((await recover(() => request('/assets', signal, form), {signal, notify: say})).id);
  };
  say('Sending canvas to local server');
  const inputAssetId = await upload(image, 'sketch');
  const maskAssetId = mask ? await upload(new ImageData(maskPixels(mask), image.width, image.height), 'mask') : undefined;
  signal.throwIfAborted();
  // requestId makes resending safe: the server returns the job it already created.
  const requestId = crypto.randomUUID();
  const body = {type: mask ? 'edit' : 'generate', inputAssetId, maskAssetId, prompt, params, clientRef, requestId};
  let unanswered = false; // the last POST went out and no reply came back
  const create = async () => {
    unanswered = true;
    try {
      const created = await request('/jobs', signal, body);
      unanswered = false;
      return created;
    } catch (error) {
      if (error.status) unanswered = false; // the server answered and created nothing
      throw error;
    }
  };
  let job;
  try { job = await recover(create, {signal, notify: say}); }
  catch (error) {
    // Cancel stops the retries at once, as does giving up after RECOVERY_MS. A request that
    // may have reached the server is cancelled by requestId: that cancels its job, or
    // blocks a POST still on its way.
    if (unanswered) {
      settleLater(requestId, 'cancel-request');
      flushPending();
    }
    throw error;
  }
  const id = pathID(job.id);
  started(id);
  const state = await watchJob(id, signal, say);
  terminal?.(state.status);
  if (state.status !== 'succeeded') throw Error(state.error?.message || 'Job ' + state.status);
  const asset = state.resultAssetId ?? /^\/api\/assets\/([a-zA-Z0-9_-]+)$/.exec(state.resultUrl)?.[1];
  const blob = await recover(() => request('/assets/' + pathID(asset), signal, undefined, true), {signal, notify: say});
  if (mask) {
    const edited = await applyResult({image,mask,feather}, blob);
    return {label,pixels:edited.data};
  }
  const candidate = await readImage(blob, image.width, image.height, true);
  return {label,pixels:protectedResult(image,candidate,null)};
}
