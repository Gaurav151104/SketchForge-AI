# SketchForge AI backend

A local job server for the studio. It accepts a sketch, or a sketch plus a selection mask. It queues a generation or a masked edit, streams progress over Server-Sent Events, and returns a 1200 × 800 candidate that the designer accepts or discards.

- **Runs on this machine only.** It listens on `127.0.0.1:8787` and rejects foreign `Host` and `Origin` headers. No accounts, keys or paid services.
- **Uses the mock provider by default.** The mock produces labelled previews with Sharp, so the full flow works without a GPU. Set `PROVIDER=comfyui` once a local ComfyUI is installed.
- **Stores only what jobs need.** Projects and versions stay in the browser. SQLite records job inputs, outputs and progress events, and files are stored by content hash.

For endpoints, events and error codes, see the [API integration guide](docs/API.md). Security controls and remaining risks are in [docs/SECURITY.md](docs/SECURITY.md).

## Run it

Requires Node.js 24 or newer. Node runs the TypeScript sources directly, with no build step. `npm install` uses `backend/.npm-cache`, so the npm cache stays on this drive.

```sh
cd backend
npm install        # first time only: about 65 MB download (npm metadata included), 65 MB on disk
npm start          # http://127.0.0.1:8787/api
npm run dev        # restarts on file changes
npm run check      # type-check (tsc 7) + full test suite
```

Then run the studio as usual from the repository root with `npm start` (port 4173). Open `http://127.0.0.1:8787/api/status` to see the active provider and queue.

To change defaults, copy `.env.example` to `.env`. No settings are secret. The main options are:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | API port. `HOST` must be a loopback address. |
| `ALLOWED_ORIGINS` | `http://127.0.0.1:4173,http://localhost:4173` | Browser origins that may call the API |
| `PROVIDER` | `mock` | `mock` or `comfyui` |
| `DATA_DIR` / `STORAGE_DIR` | `./data` / `./storage` | Database and image files (git-ignored) |
| `MAX_QUEUE`, `JOB_TIMEOUT_MS`, `JOB_MAX_ATTEMPTS`, `RETRY_DELAY_MS` | `20`, `600000`, `2`, `3000` | Queue limits and automatic retry |
| `JOB_RETENTION_DAYS`, `UNUSED_ASSET_GRACE_HOURS` | `7`, `24` | Cleanup, which runs hourly |
| `MOCK_STEP_MS`, `MOCK_FAIL_RATE` | `200`, `0` | Mock speed and simulated failures |
| `COMFYUI_*` | see `.env.example` | URL, model file names, render size, CFG |

## How a job runs

1. **Upload.** `POST /api/assets` checks the file contents and requires exactly 1200 × 800. It re-encodes to PNG, which removes metadata, binarizes masks and deduplicates by SHA-256.
2. **Queue.** `POST /api/jobs` adds a row to SQLite. One worker runs jobs in order, because a 4 GB GPU can only run one diffusion job at a time. Jobs survive restarts:
   - Shutdown puts the running job back in the queue without counting an attempt.
   - After a crash, a job resumes if it has attempts left.
   - Temporary provider errors retry after a delay.
3. **Generate.** The provider receives the whole sketch. ComfyUI renders at 768 × 512, and the result is scaled back to 1200 × 800.
4. **Edit.** Only the mask's bounding box, plus 48 px of context, goes to the provider. The patch is pasted back and composited with the binary mask. The backend checks that every protected pixel is byte-identical before saving the PNG. The backend does not feather. The studio applies its inward feather once, when it imports the result.
5. **Progress.** `GET /api/jobs/:id/events` streams `queued`, `started`, `progress`, then `succeeded`, `failed` or `canceled`. A reconnecting browser resumes from `Last-Event-ID`.
6. **Decide.** `accept` or `discard` records the designer's choice. Discarded candidates are removed on the next cleanup.

## Layout

```
src/
  index.ts, app.ts, context.ts, config.ts   startup, Express app, wiring, validated env
  middleware/   security.ts (Host/Origin/CORS/headers/rate limit), errors.ts
  routes/       health.ts, assets.ts, jobs.ts
  db/           connection.ts (node:sqlite, WAL, migrations), migrations/*.sql, repositories/
  services/     images.ts (Sharp), assets.ts, storage.ts, masks.ts, compositor.ts, cleanup.ts
  queue/        jobQueue.ts (worker, cancel, retry, recovery), runner.ts, eventBroker.ts (SSE)
  providers/    types.ts, registry.ts, mock/, comfyui/ (client, provider, workflow binder)
workflows/      ComfyUI API-format graphs + *.bindings.json (logical name → node input)
tests/          node:test unit and integration suites, fake ComfyUI server, fixtures
docs/API.md     frontend integration guide
```

Runtime folders `data/`, `storage/`, `.npm-cache/` and `.test-tmp/` are git-ignored.

Dependencies: runtime `express`, `multer`, `sharp` and `zod`; development `typescript` (7, native compiler) and `@types/*`. SQLite, fetch, WebSocket, `.env` loading and the test runner are built into Node 24.

## Switching to ComfyUI later

Nothing in this step installs ComfyUI or downloads models. [docs/REAL_AI_SETUP.md](docs/REAL_AI_SETUP.md) is the full guide for this laptop (RTX 2050 4 GB, 12 GB RAM), including deployment limits. In short:

1. Install ComfyUI (the Windows portable build works). Start it on loopback with the low-VRAM flags:
   `python main.py --listen 127.0.0.1 --port 8188 --lowvram --preview-method none`
2. Put these models in ComfyUI's model folders, or set the `COMFYUI_*` names to models you already have. The sizes are approximate, so check your data allowance:

   | File | Folder | Approx. size |
   | --- | --- | --- |
   | `v1-5-pruned-emaonly-fp16.safetensors` (SD 1.5) | `models/checkpoints` | 2.0 GB |
   | `sd-v1-5-inpainting.ckpt` (SD 1.5 inpainting) | `models/checkpoints` | 4.3 GB (fp16 safetensors variants are about 2 GB) |
   | `control_v11p_sd15_lineart_fp16.safetensors` | `models/controlnet` | 0.7 GB |

3. Run `npm run start:rtx2050`, which loads [profiles/rtx2050-4gb.env](profiles/rtx2050-4gb.env) (a `.env` still overrides it), or set `PROVIDER=comfyui` in `.env`. `GET /api/diagnostics` reports whether ComfyUI is reachable, the GPU, VRAM and RAM, missing models and nodes, and concrete fixes.

Recovery: each ComfyUI request has its own timeout, and connection errors are named (refused, timeout, reset). Short outages while polling are tolerated (`COMFYUI_POLL_ERROR_TOLERANCE_MS`). If ComfyUI restarts and forgets a prompt, the job fails as `PROVIDER_LOST_JOB` and is retried. After a connection failure the queue pauses until ComfyUI answers again, for up to `PROVIDER_RECOVERY_WAIT_MS`, so the retry isn't wasted. Uploads and new jobs return 507 when free disk drops below `MIN_FREE_DISK_MB`. Cleanup also removes stray files that have no database row.

Other things to know:

- **Changing a workflow.** Edit the graph in ComfyUI, export it with "Save (API)" into `workflows/`, and update the matching `.bindings.json`. Bindings are checked at startup.
- **Leftover files in ComfyUI.** ComfyUI keeps uploaded inputs in `input/sketchforge/` and results in `output/sketchforge/`. Clear those folders now and then.
- **Running out of GPU memory.** Lower `steps`, or set `COMFYUI_MAX_SIDE=640`.

## Tests

`npm test` runs these suites:

- configuration and security checks
- upload validation: size, type sniffing, EXIF stripping, pixel limits
- the queue lifecycle: SSE replay, cancel, retry, back-off, shutdown and crash recovery
- pixel-exact masked edits, including at canvas edges
- cleanup, the orphan-file sweep, the disk guard, missing files and the store/remove race
- cancellation races (cancel against success, accept, retry back-off and shutdown), including the studio's own `generation.mjs` client when the frontend is present
- ComfyUI recovery: restarts mid-job, lost prompts, short and long outages, diagnostics, freeing memory
- the ComfyUI provider against an in-process fake ComfyUI, covering WebSocket progress, polling fallback, interrupt, validation errors, out-of-memory errors, missing models and an unreachable server

Scratch data goes to `backend/.test-tmp/` and is deleted after each suite.

### End-to-end check with the real studio

`scripts/e2e-studio.mjs` drives the studio's Generate panel in headless Chrome against a running backend. It checks generation, SSE progress, a masked edit with pixel preservation (on both server and canvas), accept, discard, cancel, API retry and the error messages. It needs local Chrome and `playwright-core`; the install skips the browser download and leaves `package.json` unchanged.

```sh
npm install --no-save --package-lock=false playwright-core
# terminal 1 (repo root): npm start        terminal 2 (backend): MOCK_STEP_MS=250 npm start
node scripts/e2e-studio.mjs                # main flows
node scripts/e2e-studio.mjs failure        # with the backend started using MOCK_FAIL_RATE=1
```

`scripts/recovery.mjs` checks how the studio survives the backend going away. It runs its own mock backend on :8787 (stop yours first) and kills it mid-job for 3, 25, 60 and 125 seconds. Up to 120 seconds the studio shows "Reconnecting…" and the same job finishes. Past that the studio stops waiting, and the job is cancelled once the server is back. It also loses job-creation replies on purpose. One check confirms that no duplicate job appears. Another confirms that Cancel stops the creation retries and cancels the job the server made. A two-tab check has both tabs cancel during an outage and confirms that both decisions arrive. The script also covers queueing, cancel during upload, and resubmitting after a failure. It finishes by checking that no job is left running or holding an undecided result. The full run takes about 8 minutes; pass scenario names (`outage-25 queue`) to run a subset.
