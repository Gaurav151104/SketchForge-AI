# SketchForge backend: security controls and remaining risks

The backend is a **single-user, local-only** service. It listens on loopback, serves the studio running on the same machine, and talks to a local ComfyUI. It is not designed to be exposed to a network, and its configuration refuses to.

## 1. Threat model

| In scope | Out of scope |
| --- | --- |
| Websites open in the user's browser trying to drive the API (CSRF, DNS rebinding, embedding results) | Attackers with code running as the same OS user (they can read `data/` and `storage/` directly) |
| Malformed or hostile uploads (non-images, decoder exploits, oversized files) | Network attackers: nothing listens beyond loopback |
| Runaway or abusive clients: request floods, queue flooding, open streams, disk filling | Compromise of ComfyUI or its custom nodes |
| Leaking local paths, credentials or prompts through API responses and logs | Multi-user access control (there are no user accounts) |

## 2. Controls

### Network exposure
- `HOST` must be a loopback address; startup fails otherwise.
- `ALLOWED_ORIGINS` entries must be exact `http(s)` origins on a loopback host. `*`, `null`, paths and LAN or public hosts are rejected at startup.
- `COMFYUI_URL` must be loopback unless `ALLOW_REMOTE_COMFYUI=true`; `status.provider.capabilities.local` then reports `false`.
- Express `trust proxy` is off, so `X-Forwarded-*` headers are ignored.

### Origin validation (CSRF and DNS rebinding)
- **Host check:** requests must name a loopback host, which defeats DNS rebinding.
- **Origin check:** an `Origin` header must exactly match an allowed origin, or the request gets 403 before any handler runs. CORS headers are only sent to allowed origins.
- **Fetch Metadata:** browser requests without `Origin` whose `Sec-Fetch-Site` is `cross-site` or `same-site` get 403. Another page cannot use `<img src>`, `<script src>` or similar to load or probe API responses. The studio uses `fetch` and `EventSource`, which always send `Origin`.
- **Content type:** request bodies must be `application/json` (uploads: `multipart/form-data`); anything else gets 415. Cross-site form posts (`text/plain`, urlencoded) are blocked even before the Origin check would catch them.

### Security headers (every response)
`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (camera, microphone, geolocation off), `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none` and `Cache-Control: no-store` (immutable images: `private`). The server sends no `X-Powered-By` and no ETags on JSON.

### Rate limits and request size limits
| Limit | Default | Setting |
| --- | --- | --- |
| All requests per client address | 600 / min | `RATE_LIMIT_PER_MIN` |
| `POST /jobs`, `POST /jobs/:id/retry` | 30 / min | fixed |
| `POST /assets`, request cancels | 120 / min | fixed |
| JSON body | 32 KB | fixed |
| Upload file | 15 MB, 1 file, 4 fields, 6 parts | `MAX_UPLOAD_MB` |
| Uploads decoded at once | 4 (503 `UPLOADS_BUSY` beyond) | `MAX_CONCURRENT_UPLOADS` |
| Prompt, negative prompt | 1000 characters each | fixed |
| Steps | 1–50 | fixed |
| Headers | 64 headers, 16 KB (Node default) | fixed |

Limited responses carry `Retry-After` and `RateLimit-Limit` / `RateLimit-Remaining`. The limiter drops only expired windows, so a flood of addresses cannot reset other clients' counts.

### Upload validation
1. multer enforces the size, file-count and field limits, buffering in memory (nothing is written before validation).
2. **Signature check:** only PNG, JPEG and WebP magic bytes are accepted. SVG, GIF, TIFF, HEIF, PDF and HTML are refused before any decoder sees them, so libvips only parses three well-tested formats.
3. The header is read without decoding: the format must agree with the signature, and animated or multi-page images are refused. Images over 32 MP and any size other than the 1200 × 800 canvas are rejected before pixels are decoded.
4. Decoding uses `failOn: 'error'` and a pixel limit; failures become 422.
5. Every upload is **re-encoded** to a fresh PNG. EXIF, GPS, ICC text and trailing payloads (polyglot files) are never stored or served.
6. Images are stored under their SHA-256 hash and served only as `image/png` or `image/webp` with `nosniff`.
7. Images returned by ComfyUI are signature-checked and capped at 64 MB before decoding.

### File and job access
- Assets and jobs are addressed by random UUIDv4 ids, validated strictly; anything else is a 400. Client input never becomes part of a file path: storage paths are built from content hashes, and the storage layer refuses any path that resolves outside `STORAGE_DIR`.
- No route serves `data/` or `storage/` directly. The database is only reachable through the repositories.
- Jobs check asset kinds: inputs must be sketches or results, masks must be masks.
- **Optional token:** with `API_TOKEN` set (24 or more characters), every route except `GET /api/health` needs `Authorization: Bearer <token>`. It is compared in constant time and is never accepted in the URL. It is off by default because the studio does not send it yet.

### Errors and logs
- Clients see an error code and a fixed or curated message. Unexpected errors return `INTERNAL` with no stack. Framework errors such as malformed `%`-escapes become 400 with a fixed message.
- Messages from ComfyUI (job errors, `/status`, `/diagnostics`, including ComfyUI's command line) have absolute paths reduced to the file name, credential-like text redacted and control characters removed.
- Logs are one JSON object per line, so a newline in client input cannot forge an entry. Fields named like credentials, prompts, images or masks are written as `[redacted]`; token-like text in any string is redacted; long strings are cut. Prompts and image data are never logged.

### Queue and resource limits
- One GPU job at a time; at most `MAX_QUEUE` active jobs (20, or 5 in the RTX 2050 profile), with 429 `QUEUE_FULL` beyond that.
- Each job has `JOB_TIMEOUT_MS` (10 or 15 minutes) and at most `JOB_MAX_ATTEMPTS` attempts. Every ComfyUI call has its own timeout.
- Progress streams: at most `MAX_SSE_STREAMS` (32) in total and `MAX_SSE_STREAMS_PER_JOB` (4) per job, with 429 `TOO_MANY_STREAMS` beyond that. The studio then falls back to polling.
- `requestId` replays are idempotent, so retrying a lost request never duplicates a job.

### Storage cleanup and timeouts
- `MIN_FREE_DISK_MB` (1 GB) and `MAX_STORAGE_MB` (5 GB of stored images) stop uploads, new jobs and retries with 507 before the drive fills.
- Hourly cleanup deletes finished jobs after `JOB_RETENTION_DAYS`, frees discarded results, removes unused uploads after `UNUSED_ASSET_GRACE_HOURS` and sweeps orphaned files. The temp folder is emptied at startup.
- Socket limits: 20 s for headers, 120 s for a whole request, 5 s keep-alive and 1000 requests per socket. A handler that has not answered within `REQUEST_TIMEOUT_MS` (60 s) gets 503 `REQUEST_TIMEOUT`; progress streams are exempt.

## 3. Verification

- `tests/integration/security.test.ts` and `tests/unit/security.test.ts` cover the controls above: headers, origin and Fetch Metadata rules, content types, body and upload limits, rate limits, the handler timeout, stream caps, hostile uploads (SVG, GIF, HTML, fake PNG, polyglot), id traversal and injection attempts, asset kind checks, the API token, the storage quota, the queue limit, redaction of provider errors and diagnostics, generic 500s, log sanitizing, config validation and storage path confinement. `health.test.ts` and `hardening.test.ts` cover Host checks, CORS, disk-space refusal and EXIF handling.
- Run them with `npm test` in `backend/`.

## 4. Dependency review (2026-12-24)

- `npm audit` in `backend/`: **0 vulnerabilities** across 140 packages (79 production).
- Runtime dependencies are current: express 5.3.0, multer 2.5.0, sharp 0.35.6 (bundled libvips) and zod 4.6.7. `@types/node` stays on 24.x to match the Node 24 runtime.
- The studio has no npm dependencies.
- `playwright-core` is in `node_modules` but not in `package.json`. The browser check uses it, but it is not shipped or loaded by the server.
- Re-run `npm audit` after any dependency change. sharp updates matter most, because they carry the native image decoders.

## 5. Remaining risks

- **Any local process can use the API.** Loopback stops the network, not other programs or other OS users on this machine. `API_TOKEN` closes this for scripts, but the studio cannot use it yet, so it is off by default.
- **Anything served on an allowed origin is trusted.** Any page served at `http://127.0.0.1:4173` or `http://localhost:4173` (for example, another dev server reusing the port) gets full API access.
- **ComfyUI has no authentication.** Local programs can send it workflows directly, bypassing every limit here. Keep it on `--listen 127.0.0.1` and avoid untrusted custom nodes.
- **No per-user separation.** Any allowed client can list all jobs, including their prompts, and read any asset whose id it knows.
- **Rate limits are per address and in memory.** All local clients share `127.0.0.1`, so a noisy script can rate-limit the studio. Counts reset on restart.
- **Data at rest is not encrypted.** Prompts are stored in SQLite and images in `storage/`, readable by anyone with access to the user's files.
- **Limits are approximate.** The storage quota is checked per request, so concurrent uploads can overshoot it by a few files. Thumbnails are not counted. The request timeout answers the client but does not stop work already running.
- **Native decoders remain an attack surface.** PNG, JPEG and WebP are still parsed by libvips (C code). Keep sharp up to date.
- **Untested branch:** the animated-WebP refusal could not be tested, because the bundled sharp could not produce an animated WebP fixture.
- **Server-side logs** still contain stack traces with backend source paths when something fails unexpectedly. They stay on this machine.
