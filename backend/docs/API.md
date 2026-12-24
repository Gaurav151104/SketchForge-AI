# SketchForge backend: API integration guide

This guide is for the studio frontend. The API runs on the same machine as the browser and is only reachable over loopback.

- **Base URL:** `http://127.0.0.1:8787/api`
- **Allowed browser origins:** `http://127.0.0.1:4173` and `http://localhost:4173`. Change them with `ALLOWED_ORIGINS`.
- **Bodies:** JSON, except uploads, which are `multipart/form-data`.
- **Errors:** every error has this shape:
  ```json
  { "error": { "code": "CANVAS_SIZE_MISMATCH", "message": "Images must be exactly 1200 × 800 pixels…", "details": {} } }
  ```
  Branch on `code`. `message` is written to be shown to the user.

## 1. The contract in brief

| Rule | Detail |
| --- | --- |
| Canvas | Every sketch and mask must be **exactly 1200 × 800**. Nothing is resized, so the mask stays aligned with the image. |
| Image formats | PNG, JPEG or WebP, up to 15 MB and 32 megapixels. The type is detected from the file contents. Files are re-encoded to PNG, which removes EXIF and other metadata. |
| Mask | Opaque black and white, as the Exchange panel exports it. White (red channel ≥ 128) is editable and black is protected. Transparent pixels count as protected. Stored as binary 0 or 255. |
| Edit result | A full 1200 × 800 PNG. Protected pixels are **byte-identical** to the input. Editable pixels come from the model, composited with a **hard edge**. |
| Feathering | **Applied once, by the studio.** The backend never feathers. Import the result with `applyResult(doc, blob)`, which composites inside the active mask with the user's inward feather. |
| Projects and versions | Stay in IndexedDB. The backend stores only job inputs and outputs. `clientRef` can hold your project id for filtering. |
| Retention | Finished jobs are kept for 7 days. Discarded candidates are removed within about an hour. Uploads no job uses are removed after 24 hours. Copy accepted results into the project; don't keep server URLs. |

## 2. Typical flow

```js
const API = 'http://127.0.0.1:8787/api';

async function call(path, init) {
  const res = await fetch(API + path, init);
  if (res.status === 204) return null;
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error.message), body.error, { status: res.status });
  return body;
}

// 1. Upload the working canvas, and the mask for edits. Identical files are deduplicated.
async function uploadPng(blob, kind /* 'sketch' | 'mask' */) {
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', blob, `${kind}.png`);
  return call('/assets', { method: 'POST', body: form }); // { id, url, coverage? … }
}

// 2. Create a job.
const sketch = await uploadPng(await png(doc.image), 'sketch');
const mask = await uploadPng(await png(new ImageData(maskPixels(doc.mask), 1200, 800)), 'mask');
const job = await call('/jobs', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    type: 'edit', // or 'generate' (omit maskAssetId)
    inputAssetId: sketch.id,
    maskAssetId: mask.id,
    prompt: 'cobalt blue suede heel counter',
    negativePrompt: 'blurry, text', // optional
    params: { seed: 1234, steps: 20, strength: 0.75 }, // all optional
    clientRef: doc.id, // optional: your project id
  }),
});

// 3. Follow progress.
const es = new EventSource(API + `/jobs/${job.id}/events`);
es.addEventListener('position', (e) => showQueuePosition(JSON.parse(e.data).position));
es.addEventListener('progress', (e) => showProgress(JSON.parse(e.data).progress)); // 0–1
es.addEventListener('retrying', (e) => showNotice('Retrying…'));
es.addEventListener('succeeded', async (e) => {
  es.close();
  const { resultUrl } = JSON.parse(e.data);
  const blob = await (await fetch('http://127.0.0.1:8787' + resultUrl)).blob();
  const image = await applyResult(doc, blob); // studio composite: mask + feather, applied once
  // Show it as a candidate; on Accept commit it as a version and call /accept, else /discard.
});
es.addEventListener('failed', (e) => { es.close(); showError(JSON.parse(e.data).error); });
es.addEventListener('canceled', () => es.close());

// 4. Record the designer's decision.
await call(`/jobs/${job.id}/accept`, { method: 'POST' }); // or /discard
```

For a **generate** job the result is a complete new image, so use `readImage(blob, 1200, 800, true)` instead of `applyResult`.

Always call `es.close()` on a terminal event. If the browser reconnects to a finished job anyway, the server answers 204, which stops `EventSource` from retrying.

## 3. Endpoints

### Service

| Method & path | Response |
| --- | --- |
| `GET /health` | `{ ok: true, version }`. Liveness only. |
| `GET /status` | Provider name, `ok`, `detail` and `capabilities` (`{ generate, edit, maxSide, local }`), plus `info` (GPU name and VRAM for ComfyUI). Also queue counts (`queued`, `running`, `max`, `waitingForProvider`), `canvas` and `limits`. `provider.reachable` is `false` when ComfyUI isn't answering at all (as opposed to answering but missing a model). Use `provider.ok` to enable the Generate button and `provider.detail` to explain why it is disabled. `queue.waitingForProvider: true` means jobs are paused until ComfyUI comes back. |
| `GET /diagnostics` | For a settings or troubleshooting panel. `provider.diagnostics` has `{ reachable, ready, summary, latencyMs, details, recommendations[] }`, where `details` holds the ComfyUI version, device, VRAM, RAM, missing models and nodes, and queue size. `backend` has process memory (MB), system RAM, stored and free disk (MB), database size and queue state. `recommendations` is a list of plain-language fixes, empty when all is well. Contains no file paths. Can take up to 8 seconds when ComfyUI is unreachable. |
| `GET /providers` | The active provider and the ones available. |

### Assets

| Method & path | Notes |
| --- | --- |
| `POST /assets` | multipart with `kind` (`sketch` or `mask`) and `file`. Returns **201** for new content or **200** for an existing duplicate. The body is `{ id, kind, width, height, bytes, sha256, url, thumbnailUrl, createdAt }`, plus `coverage` (fraction editable) for masks. |
| `GET /assets/:id` | The PNG. Immutable, with an `ETag`, so `If-None-Match` returns 304. Works cross-origin with `fetch` and `<img crossorigin="anonymous">`. |
| `GET /assets/:id/thumbnail` | WebP, at most 300 × 200. |
| `GET /assets/:id/meta` | The same JSON as the upload response. |

The inputs for a job can be an uploaded **sketch** or an earlier **result** (to chain edits). Masks must be assets uploaded as `mask`.

### Jobs

| Method & path | Notes |
| --- | --- |
| `POST /jobs` | Body as in the flow above. `prompt` is 1–1000 characters. `params.seed` is 0–4294967295 (random if left out). `params.steps` is 1–50 (default 20). `params.strength` is 0–1: ControlNet weight for generate (default 0.75), denoise for edit (default 1, which inpainting models need to change colours; lower values keep more of the original). Generate only: `params.cleanup` (default `true`) removes faint construction lines outside the drawing before ControlNet sees it; `params.background` is `studio` (default: starts from a white page for a plain light background) or `scene` (the model chooses, as before). Edit only: `params.editMode` is `restyle` (default: keeps the selection's edges and shading structure and changes colour or material; uses the base checkpoint with the lineart ControlNet on Canny edges) or `inpaint` (the inpainting checkpoint repaints the selection freely, better for adding or removing parts); `params.colorGuide` (default `true`): when the edit prompt names a colour ("bright orange", "deep red", "cognac"...), the selection is first recoloured to it, keeping its brightness detail, and refined at reduced denoise (strength × `COMFYUI_COLOR_GUIDE_DENOISE`, 0.55 by default; raise it for stronger material changes); a render that still drifts is pulled back to the colour inside the selection. Set `false` to redraw the selection from noise as before. `params.detail` is 0–1 (default 0), how much of the original fine texture returns inside the selection after the render (useful for colour-only changes; leave at 0 when the material itself changes). Sending a generate-only parameter on an edit, or the reverse, returns 400. Unknown fields are rejected. Returns **202** with the job and a `Location` header. Optional `requestId` (8–100 letters, digits, `-` or `_`; a UUID works) makes the request safe to resend: sending the same body and `requestId` again returns the original job with **200**, even after it finished or when the queue is full. Reusing a `requestId` for a different job returns 409 `REQUEST_ID_REUSED`. |
| `GET /jobs` | Query: `clientRef`, `status`, `limit` (1–100, default 20) and `before` (a cursor: the `nextCursor` from the previous page). Returns `{ jobs, nextCursor }`, newest first. |
| `GET /jobs/:id` | One job (shape below). |
| `GET /jobs/:id/events` | The SSE stream (section 4). |
| `POST /jobs/:id/cancel` | A queued job returns **200** with `status: "canceled"`. A running job returns **202** with `cancelRequested: true`, and the stream then sends `canceled`. A job that already finished returns 409 `JOB_FINISHED`. |
| `POST /jobs/requests/:requestId/cancel` | For a client that sent `POST /jobs` but never saw the reply. Returns **200** `{ requestId, job }`. If the request created a job, a queued or running job is cancelled, an undecided result is discarded, and an accepted one is left alone. If no job exists yet, `job` is `null` and the `requestId` is blocked: a `POST /jobs` that arrives later with it returns 409 `REQUEST_CANCELED` and creates nothing. Repeating the call is harmless. Blocked IDs expire with job retention. |
| `POST /jobs/:id/retry` | Body `{ seed? }`. Starts a **new** job linked by `retryOf`. Failed or canceled jobs keep their seed. A succeeded job gets a new random seed, which makes this a "try another variation" action. Returns 202. |
| `POST /jobs/:id/accept` / `discard` | Only for `succeeded` jobs. Repeating the same call is harmless. Changing the decision returns 409 `DECISION_FINAL`. Discarding frees the result file. |
| `DELETE /jobs/:id` | Only for finished jobs. Also deletes the result if nothing else uses it. Returns 204. |

The job object:

```json
{
  "id": "…", "type": "edit", "status": "queued|running|succeeded|failed|canceled",
  "provider": "mock", "prompt": "…", "negativePrompt": null,
  "params": { "seed": 1234, "steps": 20, "strength": 0.75 },
  "inputAssetId": "…", "maskAssetId": "…", "resultAssetId": null, "resultUrl": null,
  "clientRef": "…", "decision": null, "progress": 0, "position": 1,
  "attempts": 0, "maxAttempts": 2, "cancelRequested": false, "retryOf": null,
  "error": null, "eventsUrl": "/api/jobs/…/events",
  "createdAt": "…", "startedAt": null, "finishedAt": null
}
```

`error` is `{ code, message, retryable }` when a job failed. `position` is the job's place in the queue, counting from 1, or `null` when it isn't queued.

## 4. Progress events (SSE)

Every event's `data` is JSON and includes `jobId`. Stored events carry an `id:`. The browser sends that id back as `Last-Event-ID` when it reconnects, and the server replays only what was missed. A `?lastEventId=` query parameter works the same way.

| Event | Data | Notes |
| --- | --- | --- |
| `queued` | `{ position }` | When the job is created, and again after an automatic retry. |
| `position` | `{ position }` | No id (not stored). Sent when the queue moves. |
| `started` | `{ attempt, provider }` | |
| `progress` | `{ step, total, phase, progress }` | `phase` is `queued` or `sampling`. `progress` is 0–1. |
| `retrying` | `{ attempt, maxAttempts, delayMs, error }` | A temporary provider error. The job is queued again after `delayMs`. |
| `requeued` | `{ reason, position }` | `shutdown` or `interrupted`: the server restarted, and the job will continue. |
| `succeeded` | `{ resultAssetId, resultUrl }` | Terminal. |
| `failed` | `{ error: { code, message, retryable } }` | Terminal. |
| `canceled` | `{ reason }` | Terminal. |

The server sends a heartbeat comment every 15 seconds.

## 5. Error codes

**Request errors** (an HTTP error response):

| HTTP | Codes |
| --- | --- |
| 400 | `VALIDATION_FAILED` (with `details[]`), `INVALID_JSON`, `UPLOAD_INVALID`, `INPUT_INVALID`, `MASK_INVALID`, `MASK_NOT_ALLOWED`, `BAD_REQUEST` (malformed URL), `REQUEST_ABORTED` |
| 401 | `UNAUTHORIZED`: only when `API_TOKEN` is set and the request lacks `Authorization: Bearer <token>` |
| 403 | `HOST_NOT_ALLOWED`, `ORIGIN_NOT_ALLOWED` (also for cross-site requests without an allowed `Origin`) |
| 404 | `NOT_FOUND`, `ROUTE_NOT_FOUND` |
| 409 | `JOB_FINISHED`, `JOB_ACTIVE`, `JOB_NOT_SUCCEEDED`, `DECISION_FINAL`, `REQUEST_ID_REUSED`, `REQUEST_CANCELED` |
| 413 | `FILE_TOO_LARGE`, `IMAGE_TOO_LARGE`, `BODY_TOO_LARGE` |
| 415 | `UNSUPPORTED_IMAGE` (not PNG, JPEG or WebP by its signature, or animated), `UNSUPPORTED_MEDIA_TYPE` (a body that is not JSON, or an upload that is not multipart) |
| 422 | `CANVAS_SIZE_MISMATCH` (`details: { width, height }`), `MASK_EMPTY`, `IMAGE_DECODE_FAILED`, `UNSUPPORTED_JOB_TYPE` |
| 410 | `ASSET_FILE_MISSING`: the database knows the asset but its file was deleted from disk |
| 429 | `QUEUE_FULL` (20 active jobs), `RATE_LIMITED` (with a `Retry-After` header), `TOO_MANY_STREAMS` (progress streams over `MAX_SSE_STREAMS` or `MAX_SSE_STREAMS_PER_JOB`; poll `GET /jobs/:id` instead) |
| 500 | `INTERNAL` (fixed message; details go to the server log only) |
| 503 | `UPLOADS_BUSY` (more than `MAX_CONCURRENT_UPLOADS` uploads at once), `REQUEST_TIMEOUT` (no answer within `REQUEST_TIMEOUT_MS`). Both send `Retry-After`; retrying is safe. |
| 507 | `INSUFFICIENT_STORAGE` (`details: { freeMb }`): free disk is below `MIN_FREE_DISK_MB`. `STORAGE_QUOTA_EXCEEDED` (`details: { storedMb, quotaMb }`): stored images reached `MAX_STORAGE_MB`. Returned by uploads, new jobs and retries. |

**Job errors** (`job.error.code` and the `failed` event):

| Code | Meaning | Automatic retry |
| --- | --- | --- |
| `PROVIDER_UNAVAILABLE` | ComfyUI isn't running or can't be reached. The message names the cause, for example "is not running (connection refused)" or "dropped the connection". The queue waits for ComfyUI to answer before retrying. | yes |
| `PROVIDER_LOST_JOB` | ComfyUI forgot the prompt, usually because it restarted mid-job | yes |
| `PROVIDER_BAD_OUTPUT` | The provider returned no image or an unreadable one | yes |
| `PROVIDER_HTTP_ERROR` | ComfyUI returned an unexpected HTTP status | only for 5xx |
| `PROVIDER_EXECUTION_FAILED` | The workflow failed, for example the GPU ran out of memory (the message includes a hint) | no |
| `WORKFLOW_INVALID` | ComfyUI rejected the workflow, for example a missing model | no |
| `RESULT_UNCHANGED` | The selected pixels didn't change | no |
| `JOB_TIMEOUT` | Longer than `JOB_TIMEOUT_MS` (10 minutes by default) | no |
| `INTERRUPTED` | The server stopped mid-job and no attempts were left | no |
| `INPUT_MISSING` | An input asset was cleaned up | no |
| `ASSET_FILE_MISSING` | An input's file was deleted from disk outside the app | no |
| `MOCK_FAILURE` | Simulated failure (`MOCK_FAIL_RATE`) | yes |

The **Retry** button can call `POST /jobs/:id/retry` for any finished job, whatever its code.

## 6. Security notes for the UI

- The API trusts only loopback hosts and the configured origins. A page on any other site gets 403, even for simple requests that wouldn't trigger a CORS preflight. Requests with a body must be `application/json` (uploads: `multipart/form-data`).
- Load API images with `fetch` (as the studio does), not `<img src>` pointing at the API: responses carry `Cross-Origin-Resource-Policy: same-origin` and cross-site no-cors requests are refused.
- Job error messages from ComfyUI have local file paths and credential-like text removed before they are stored or shown.
- See [SECURITY.md](SECURITY.md) for all controls and the remaining risks.
- Images leave the browser only to this local backend, and from there only to the local ComfyUI. `status.provider.capabilities.local` is `false` if ComfyUI was configured on another machine. Before the first Generate, tell the user where the images go.
- Mock results show a **MOCK PREVIEW** badge (generate) or a diagonal hatch (edit), and `job.provider` is `"mock"`. Label them in the UI so nobody mistakes them for real output.
