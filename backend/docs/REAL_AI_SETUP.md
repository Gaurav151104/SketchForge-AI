# Real AI setup and deployment limits

This guide covers moving from the mock provider to real Stable Diffusion through ComfyUI on the development laptop: an RTX 2050 with 4 GB VRAM, 12 GB RAM, Windows. None of this has been installed or downloaded yet. Everything below about the ComfyUI side was tested only against the fake ComfyUI server in `tests/fakeComfy.ts`. Treat the timings and memory figures as estimates until they have been measured on the real hardware.

## 1. What you need

| Item | Notes |
| --- | --- |
| ComfyUI | The Windows portable build includes Python and PyTorch for CUDA (a download of about 2 GB). A manual install needs Python 3.10 to 3.12 and a CUDA build of PyTorch. |
| NVIDIA driver | A recent Game Ready or Studio driver. Check it with `nvidia-smi`. |
| Disk | About 10 GB free on D: for ComfyUI and the models, plus `MIN_FREE_DISK_MB` (2 GB in the profile) for SketchForge itself. |
| Data | Roughly 5 to 9 GB of downloads in total (table below). Use an unmetered connection. |

### Models

Only the SD 1.5 family fits this GPU. SDXL, SD3 and Flux need more VRAM and RAM than this laptop has.

| Setting | Default file | Folder in ComfyUI | Approx. size |
| --- | --- | --- | --- |
| `COMFYUI_CHECKPOINT` | `v1-5-pruned-emaonly-fp16.safetensors` | `models/checkpoints` | 2.0 GB |
| `COMFYUI_INPAINT_CHECKPOINT` | `sd-v1-5-inpainting.ckpt` | `models/checkpoints` | 4.3 GB (fp16 safetensors builds are about 2 GB) |
| `COMFYUI_CONTROLNET` | `control_v11p_sd15_lineart_fp16.safetensors` | `models/controlnet` | 0.7 GB |

- **Choosing files.** Prefer `.safetensors` files. A `.ckpt` file can run code when it is loaded, so only use one from a source you trust. If you use different files, set their names in the `COMFYUI_*` settings. Any SD 1.5 checkpoint works for generation. Edits need an inpainting checkpoint (9-channel UNet). Some fp16 safetensors builds store every key under a `state_dict.` prefix; ComfyUI needs that prefix removed. The RTX 2050 profile expects such a converted file, named `sd-v1-5-inpainting.comfy-fp16.safetensors`.
- **Licences.** SD 1.5 is under the CreativeML OpenRAIL-M licence, which restricts some uses. Read it, and the licence of any fine-tune you pick, before shipping output commercially.
- **Custom nodes.** None are needed. The workflows in `workflows/` use only core nodes. `GET /api/diagnostics` lists any node your ComfyUI build is missing.

## 2. Starting it

1. Start ComfyUI, on loopback only:

   ```sh
   python main.py --listen 127.0.0.1 --port 8188 --lowvram --cache-none --disable-pinned-memory --preview-method none --disable-auto-launch --offline
   ```

   With the portable build, put the same flags on the `python_embeded\python.exe -s ComfyUI\main.py` line of `run_nvidia_gpu.bat`. `--lowvram` moves parts of the model between RAM and VRAM as needed. `--cache-none` keeps no models or node outputs in RAM between prompts. `--preview-method none` skips preview images, which SketchForge doesn't use. `--offline` stops ComfyUI from checking the internet. Never use `--listen 0.0.0.0`: ComfyUI has no authentication.

2. Start the backend with the low-VRAM profile:

   ```sh
   cd backend
   npm run start:rtx2050
   ```

   This loads [profiles/rtx2050-4gb.env](../profiles/rtx2050-4gb.env): `PROVIDER=comfyui`, renders at 576 × 384, unloads the models after every job, one job at a time with a queue of at most 5, a 15-minute job timeout, one image-processing thread, and longer tolerances for slow answers. A `backend/.env` file, or real environment variables, override any value in it. The order doesn't matter: if ComfyUI starts second, `/api/status` turns ready within a few seconds.

3. Check readiness at `http://127.0.0.1:8787/api/diagnostics`. When `provider.diagnostics.ready` is `true` and `recommendations` is empty, you're done. Otherwise every recommendation says what to change, for example:

   | Recommendation | Fix |
   | --- | --- |
   | not running (connection refused) | Start ComfyUI, or fix `COMFYUI_URL`. |
   | Missing models | Put the files in the folders above, or set the `COMFYUI_*` names. |
   | Missing nodes | Update ComfyUI. |
   | Running on CPU | Install the CUDA build of PyTorch, or check the driver. |
   | `--lowvram` not set | Restart ComfyUI with the flags above. |
   | Free RAM low | Close other apps, or set `COMFYUI_FREE_MEMORY_AFTER_JOB=true`. |

4. Generate once from the studio. The first job loads the models and is much slower than the jobs after it.

## 3. What to expect

Measured on the RTX 2050 (4 GB) laptop with 12 GB RAM, ComfyUI 0.49 and the profile above, 20 steps. Every job reloads its models because the profile unloads them after each job.

| | Measured |
| --- | --- |
| Generation, 576 × 384, with ControlNet | 16 to 19 s across five products (most of it loading models); 2.1 to 2.4 GB peak VRAM |
| Generation, 768 × 512 (`COMFYUI_MAX_SIDE=768`) | 22 to 30 s; 2.2 to 2.3 GB peak VRAM |
| Masked edit, restyle (default) | 13 to 23 s; 2.1 GB peak VRAM |
| Masked edit, inpaint | 11 to 15 s; 2.4 GB peak VRAM |
| VRAM between jobs | about 180 MB (models unloaded) |
| SketchForge backend memory | about 90 MB idle (measured with the profile, ComfyUI not running) |
| ComfyUI memory | several GB of system RAM with `--lowvram`. 12 GB total is tight alongside a browser. |

The backend renders generations at most `COMFYUI_MAX_SIDE` px on the long side (576 in the profile) and scales the result back to 1200 × 800 before compositing. Edit crops get the same pixel count as a full render (a long, thin selection such as a sole renders at about 760 × 296 instead of 576 × 224). Protected pixels are never touched, whatever the model returns.

### Quality pipeline

- **Sketch cleanup** (`params.cleanup`, on by default). Faint construction and perspective lines outside the drawing are removed before ControlNet sees the sketch; otherwise they come back as streaks or patterns in the background. The drawing is located from its strong strokes, so hatching and detail lines inside it are kept. Inputs that are not line drawings (photos) are passed through unchanged.
- **Studio background** (`params.background`, `studio` by default). Sampling starts from a page that is white around the drawing and neutral grey inside it, so the background comes out plain without pulling the product toward white. `scene` lets the model choose a setting, as before. Inputs that are not line drawings always render as a scene.
- **Restyle edits** (`params.editMode`, `restyle` by default). The base checkpoint redraws only the selection, guided by the lineart ControlNet on the Canny edges of the current design. Seams, panels and shading structure stay; colour and material follow the prompt. `inpaint` uses the inpainting checkpoint, which suits adding or removing parts but tends to copy the colours around the selection.
- **Detail transfer** (`params.detail`, 0 by default). Restores a share of the original fine texture inside the selection after the render. The effect is small on renders this size and can ghost the old structure when the material changes, so it is opt-in.

### Evaluation (five products, RTX 2050)

Sneaker, car, headphones, chair and bag sketches with faint construction lines; seed 12518 for generation, 32504 for edits, 20 steps.

| | Before (raw sketch, scene, inpaint edits) | After (defaults) |
| --- | --- | --- |
| Construction lines in the background | visible as streaks/patterns in 2 of 5 | none |
| Plain background (σ of page luminance) | 27 to 75 | 0.3 to 4.7 (car 40: floor reflection) |
| Sketch lines with a rendered edge within 3 px | 0.60 to 0.87 | 0.59 to 0.81 at 576; car 0.80 at 768 |
| Colour edits that took (sole orange, body red, cushions tan, seat green, flap cognac) | 4 of 5 (car body stayed silver) | 5 of 5 |
| Pixels changed outside the mask (25 edits) | 0 | 0 |

768 × 512 fits in 4 GB but is not uniformly better: the car follows the sketch more closely, while the chair lost its open backrest and the sneaker changed colour layout. The profile stays at 576.

## 4. Tuning and troubleshooting

- **CUDA out of memory.** The job fails with `PROVIDER_EXECUTION_FAILED` and a hint. In order, try: set `COMFYUI_MAX_SIDE=640` (or 512), lower `steps` in the studio, and start ComfyUI with `--novram` (much slower). Close other GPU users too, such as games and some browser tabs.
- **Windows starts paging, or the laptop crawls.** Keep `COMFYUI_FREE_MEMORY_AFTER_JOB=true` (the profile default). ComfyUI then unloads the models after every job, and each job reloads them (adding roughly 5 to 20 seconds).
- **An edit keeps the old colour.** Name the colour in the prompt ("bright orange sole", "deep red paint"). Edits then use the colour guide (`params.colorGuide`, on by default): the selection is pre-tinted to that colour, keeping its brightness detail, then refined at `COMFYUI_COLOR_GUIDE_DENOISE` (0.55). Measured on five products, colour error (ΔE) fell from 33–98 to 2–13 in both edit modes, with 0 pixels changed outside the mask. Raise the denoise for a stronger material change; lower it to keep more of the original texture. The tint keeps fine texture (grain, creases) and only uses as much contrast as the target colour has room for, so a near-white edit reads light grey-white rather than flat white. A light, neutral studio backdrop that the selection overshoots is left out of the tint and the colour pull, so it cannot turn into a coloured fringe. A darker or busy backdrop inside the selection is still recoloured: keep selections tight there.
- **A large, uniform selection stays its old colour.** On a white bag, a cognac flap edit only coloured the flap edge in both modes. Generate the product closer to the target colour first, or select a smaller area.
- **A dark product comes out pale, or the background is busy.** Check that the input is a line drawing on a light page; otherwise cleanup and the studio start are skipped. Set `background: scene` if you want a setting rather than a studio backdrop.
- **ComfyUI crashes or restarts mid-job.** No action needed. The backend notices that ComfyUI no longer knows the prompt (`PROVIDER_LOST_JOB`), or that the connection dropped (`PROVIDER_UNAVAILABLE`). It then pauses the queue until ComfyUI answers again, for up to `PROVIDER_RECOVERY_WAIT_MS` (2 minutes in the profile), and retries the job once (`JOB_MAX_ATTEMPTS=2`). The studio shows a `retrying` event.
- **Jobs time out.** `JOB_TIMEOUT_MS` is 15 minutes in the profile. A timeout usually means ComfyUI is paging heavily: see the two items above.
- **Low disk.** Uploads and new jobs return 507 when free space drops below `MIN_FREE_DISK_MB`. Results you discard are deleted, and cleanup runs every hour.
- **Changing workflows.** See "Switching to ComfyUI later" in the [README](../README.md).

## 5. Deployment limits

The backend is built for **one person on one machine**. Before using it any other way, these need to change:

- **Loopback only, no accounts.** It refuses non-loopback `HOST` values at startup, checks the `Host` header, and trusts only the configured browser origins. There is no login, no HTTPS and no per-user data. Putting it on a network or the internet would need authentication, TLS, per-user storage and a new threat model.
- **One GPU, one worker.** Jobs run strictly one at a time. Waiting time grows linearly with the queue (`MAX_QUEUE` is 5 in the profile, 20 by default).
- **One process.** SQLite in WAL mode, an in-memory event broker and in-memory rate limits all assume a single backend process. Don't run two copies on the same `DATA_DIR`.
- **Not yet proven on real models.** The ComfyUI client, workflows, bindings, progress, recovery and diagnostics are tested only against a fake server that copies ComfyUI's API. Expect to adjust the workflow graphs, and possibly the bindings, the first time a real ComfyUI version runs them.
- **Quality limits of SD 1.5.** Product renders at 768 × 512 (576 × 384 with the RTX 2050 profile), upscaled to 1200 × 800, will be soft. Text, logos and fine mechanical detail are unreliable. Masked edits blend at the mask edge and depend on the inpainting model.
- **ComfyUI keeps its own copies.** Uploaded inputs stay in ComfyUI's `input/sketchforge/` folder and results in `output/sketchforge/`. SketchForge doesn't delete them, so clear those folders now and then.
- **Windows power settings.** Sleep or hibernation while a job runs kills the CUDA context. After waking, the job comes back through the recovery path above, or fails as `JOB_TIMEOUT`. Keep the laptop plugged in and awake during long sessions.
- **The browser holds the projects.** Projects and versions live in the browser. The backend keeps only jobs (7 days) and the images they use. Clearing browser storage loses project history, even though the images remain on the backend until cleanup.
- **No GPU metrics while running.** Diagnostics report VRAM and RAM as ComfyUI sees them when you ask. There is no history or alerting.
