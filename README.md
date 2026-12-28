# SketchForge AI

**Turn a product sketch into a render, then change one part without repainting the rest.**

[Open Studio](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/studio.html) · [Try the sneaker](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/studio.html?study=0) · [Architecture](#architecture) · [Local setup](#try-it-locally) · [Deployment](CLOUDFLARE.md)

| Sketch | Gallery example |
| --- | --- |
| ![Sneaker line drawing](dist/assets/sketch.webp) | ![Aero Runner gallery illustration](dist/assets/shoe.webp) |

*The gallery pairs a drawing with a prepared design study. Open the sneaker to edit it immediately.*

## Your first edit

Try changing the sneaker’s orange heel to blue. This works in a browser without a key, a GPU or an AI request.

1. [Open Aero Runner](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/studio.html?study=0). Press **W** and click the orange heel.
2. Check the blue overlay. Press **B** to brush in missing areas. Hold **Alt** and brush to remove any spill. Zoom in with the mouse wheel.
3. Choose **Finish → Tint → Cobalt**, then **Apply finish**.
4. Drag **Compare** to check the heel against the original. Press **V** to save a version.
5. Choose **Export PNG** for a finished image. Choose **Projects → Back up** for an editable project you can move to another browser.

### Check the edit

- **Selection → Coverage** shows how many pixels the mask includes before feathering. Selected and protected counts add up to 960,000.
- **Compare → Show differences** highlights changed pixels in orange. Gray pixels are unchanged. You can also compare two saved versions. A pixel counts once if any RGBA channel differs. Selected pixels that stayed the same do not count as changes.
- **Export PNG** saves the artwork without the difference map. To check a single edit, compare the versions immediately before and after it.

## From your own sketch to a product

1. **Draw or upload.** Open [a new canvas](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/studio.html?new=1). Draw with **P**, choose **Import** for a PNG, JPEG or WebP, or start with **Try a lamp outline**.
2. **Prepare the lines.** Use **Clean sketch** to inspect gaps. Compare before applying so fine details survive. [Sketch Inspector](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/sketch-inspector.html) also helps with framing.
3. **Render the whole design.** Clear any selection. Open **Generate** and choose a mode below. For the browser demo choose **Preview demo**. For AI, describe the product, viewpoint and material.
4. **Review first.** Compare the preview with the original. Choose **Accept result** to commit it or **Discard** to keep the existing canvas.
5. **Change one component.** Brush the part on the accepted render. Open **Generate** again. Name the part in the prompt and check the seam before accepting.

| Task | Example prompt |
| --- | --- |
| Generate | Side view of a white mesh running shoe on a plain studio background. Preserve the drawn profile, panel lines and sole thickness. |
| Edit | Turn the rubber sole bright orange. Keep its tread, shadow and position. Leave the upper and laces unchanged. |

## Try a material locally

1. In **Exchange**, export the current image. If you already selected a part, export its black and white mask too.
2. Optionally open **Magic Select (experimental)**, load that same PNG, click the part and correct the mask with the brush. V1 is the default for uploads. Choose V3 in Candidate to compare its proposal with V1. V2 and V3 are experimental. Check the edges carefully, especially on reflective or narrow parts. [Evaluation and limitations](docs/SMART_SELECTION_V3.md). Export the mask.
3. Open **Material Mapping** from Exchange. Open the PNG first, then import the matching mask. Pick a finish and export the result. The tools run in separate tabs and do not update Studio automatically.
4. Back in Studio, keep the original image open. Choose **Exchange → Import B&W mask** for the Magic Select PNG. Check the blue overlay and refine it if needed. Undo restores the previous selection.
5. Choose **Exchange → Import result** for the finished PNG. Only selected pixels can change. Use zero feather for an exact transfer. A mask stores positions only, so always use the same image and framing in all three tools.

## Present a design

Open **Exchange → Open Presentation Board** in Studio. The board opens in a new tab. Add three exported images from your design process or choose **Load example** to try Aero Runner without using AI. Select a layout and export a PNG before closing the tab. Boards are temporary and separate from saved Studio projects. [Layouts, image limits and printing](docs/PRESENTATION.md)

## Choose a mode

| Mode | What happens | Access |
| --- | --- | --- |
| Offline demo | Browser shading for a closed sketch or tint for a selection | Anyone using Studio |
| Cloudflare AI | FLUX.2 Klein 4B processes a canvas and prompt | Hosted Studio with Turnstile and daily limits |
| Local backend with mock provider | Exercises uploads, progress, retry and cancellation | Node.js 24 |
| Local backend with ComfyUI | Uses Stable Diffusion 1.5 and ControlNet or inpainting | Local setup and model weights |

**Cloud privacy.** Selecting **Send to Cloudflare** uploads the full canvas and prompt, even for a small edit. The mask stays in the browser. Use material you have permission to share. [Privacy Policy](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/privacy.html) · [Terms and Conditions](https://sketchforge-studio-preview.gauravnalavade6042.workers.dev/terms.html)

## Architecture

```mermaid
flowchart TD
  A["Draw, import or open a study"] --> B["Studio · JavaScript and Canvas"]
  B --> C["Clean lines and select a component"]
  C --> D{"Rendering mode"}
  D -->|Browser| E["Web Worker · material shading"]
  D -->|Cloud| F["Cloudflare Worker · access checks"]
  F --> G["Durable Object · usage limits"]
  G --> H["Workers AI · FLUX.2 Klein 4B"]
  D -->|Local| I["Express and TypeScript · SQLite job queue"]
  I --> J["ComfyUI or mock provider"]
  E --> K["Studio preview · apply selection and feather"]
  H --> K
  J --> K
  K -->|Discard| B
  K -->|Accept| L["Canvas and version history"]
  L --> M["IndexedDB · browser projects"]
  L --> N["PNG or editable backup"]
  L --> O["Read-only pixel comparison"]
  B -. Optional sign-in .-> P["Supabase Auth"]
```

**Accounts are optional and disabled by default.** [Supabase setup and testing](docs/AUTH_SETUP.md) covers email, Google and recovery. Signing in does not move projects out of the browser or change AI permissions or usage limits.

### What we built

- **Sketch preparation.** A browser worker identifies contours, faint guides and possible gaps. You review changes before applying them.
- **Material previews.** A bundled model estimates surface direction for lighting and texture. The browser can preview materials without a cloud request.
- **Selective editing.** The compositor starts with the existing pixels and applies the candidate inside the mask. Feathering softens the inner edge. The model can still move details inside the selection, so inspect the boundary.
- **Local inference.** Express queues jobs in SQLite. Studio receives progress through server-sent events, falls back to polling and can recover after a brief outage. The local backend limits the edit to a crop and checks protected pixels.
- **Hosted inference.** The Worker checks the request before calling Workers AI. Owner access uses a secret key. Visitor mode requires a verified Turnstile token when enabled. The shared default is 60 reservations per UTC day, including owner use. Visitor limits are two per minute, eight per day and one running at a time. Other activity on the same account can exhaust the provider quota earlier.

### Where to look in the code

| Area | Source |
| --- | --- |
| Canvas, selections and project history | [Studio](dist/studio.mjs) · [Selection](dist/selection.mjs) · [Versions](dist/versions.mjs) |
| Sketch analysis and shading | [Inspector engine](dist/intelligence/engine.mjs) · [Materials](dist/engine.mjs) |
| Cloud requests and protection | [Browser client](dist/cloud.mjs) · [Worker](worker.mjs) · [Cloud tests](tests/cloud.test.mjs) |
| Local API and models | [Backend](backend/README.md) · [API](backend/docs/API.md) · [GPU setup](backend/docs/REAL_AI_SETUP.md) |
| Saving and portability | [Drafts](dist/drafts.mjs) · [Backups](dist/backup.mjs) |

### Troubleshooting

| What you see | What to do |
| --- | --- |
| Preview asks for a key | This deployment is in owner mode. Use Offline demo. Never share the owner key. |
| Only part of the sole changed | Re-select the entire sole on the current render. Reusing an older selection can leave gaps. |
| A halo appears near the heel | Discard, zoom in, subtract background pixels and try light feathering. |
| Daily limit reached | Use browser tools or local AI. The shared counter resets at midnight UTC, 5:30 AM in India. |
| Project missing on another device | Use **Projects → Restore file** with your saved `.sketchforge` backup. |

## Try it locally

Use Node.js 24 in the project directory. The browser app needs no package installation or API keys.

```sh
git clone https://github.com/Gaurav151104/SketchForge-AI.git
cd SketchForge-AI
npm start
```

Open [the studio homepage](http://127.0.0.1:4173/) in a modern browser. Serving the directory over HTTP lets the browser load ES modules and the rendering worker.

- **Make a concept.** Choose Start sketching and Try a lamp outline. Select a color and Satin, Metal, or Fabric, then use Render sketch. Drag the Compare slider to see the difference.
- **Edit a detail.** Open Aero Runner from the gallery. Click the orange heel and choose Finish and use Tint with Cobalt, then Apply finish. The blue overlay marks your selection. Use the tolerance slider and click again to adjust it. Brush select adds to an existing selection.
- **Use your own work.** Sketch closed shapes, or import a PNG, JPEG, or WebP up to 15 MB. The image is fitted onto a white 1200 × 800 canvas. Simple shapes with dark, continuous edges work best.
- **Keep a copy.** Projects keeps designs in the current browser using IndexedDB. Undo and redo cover up to 12 changes during a session. Export PNG saves the current canvas without UI or selection overlays. Clearing site data removes the drafts.

Keyboard shortcuts include P for pencil, O for ellipse, R for rounded rectangle, E for eraser, B for brush selection, W for color selection, and Escape to close comparison or clear a selection. Use Ctrl/Cmd+Z to undo and add Shift to redo.

## Editor controls

- **Move around.** Scroll over the canvas to zoom about the pointer. Hold Space and drag, use H for the hand, or pinch and pan with two fingers. Press 0 to fit or 1 for actual pixels. Use + and − to zoom and ? for the shortcut list.
- **Select.** Trace with L to close a freehand lasso, brush with B, or pick a connected color with W. Choose Replace, Add or Subtract. Hold Shift to add or Alt to subtract during one gesture. Use [ and ] to resize the active brush. I inverts the selection. Escape clears it. Feathering softens only the inside edge.
- **Keep components.** Choose Save selection and enter a name. The component stores a copy of the binary mask and its feather radius. Click its name to recall it, or Rename to relabel it. Components belong to the document and use canvas coordinates.
- **Keep versions.** Press V to save a named PNG checkpoint, restore a previous one, or select any two entries for the comparison slider. Restore saves the current nonempty canvas first. New edits can branch from the restored checkpoint. Compare below the canvas shows the last image change. Versions capture artwork, while components remain available across versions.
- **Storage.** Opening a different design starts a separate undo stack. Projects include saved versions and components. The studio keeps all designs until you delete them or browser storage is cleared or evicted. Opening a project does not change its last-edited timestamp.

## Projects and recovery

Open **Projects** to search by name and see previews in last-edited order. Rename changes the saved project. Duplicate creates a separate copy and leaves the current design open. Delete asks for confirmation and removes that project with all saved versions. In **Selection**, deleting a saved component keeps the active selection and artwork unchanged.

- **Back up** downloads the open project as a local `.sketchforge` file. The file includes the working canvas, comparison image, original canvas and untouched upload where available, active mask, feather settings, saved components and named versions with their parent links. Treat it as private because the original upload may contain metadata. Session undo history and view settings stay local.
- **Restore file** validates the file and opens it as a new project. The current format supports 1200 × 800 documents up to 256 MiB, 128 saved masks and 512 checkpoints. Use a trusted file. A backup is independent of the browser profile and requires no network access.
- **Unsaved changes** remain in memory when an autosave fails. Open Projects and back up before leaving. Free space and use Retry save. The storage estimate covers the whole site and may be unavailable. If another tab edited the same project, back up your changes and reopen its latest saved copy before editing again.
- **Existing drafts** migrate when the studio first opens. Close older studio tabs if the browser blocks the database upgrade. The library cannot recover drafts previously removed by the old five-item limit.

## Local image exchange

1. Import an image or draw in the studio. Select a component. For a full replacement, clear any selection and press I.
2. Open **Exchange** and export the current image and B&W mask separately. Both PNGs are 1200 × 800 regardless of screen zoom. The mask is opaque RGB black for protected pixels and white for editable pixels. Read a color channel, not the alpha channel, in the external tool.
3. Preserve aspect ratio, registration and final dimensions. If a workflow pads or resizes internally, reverse the exact transform before exporting. Keep the same document, version and selection active in the studio.
4. Use **Import result** for a matching PNG, JPEG or WebP. The studio rejects mismatched sizes and applies the candidate only inside the active mask, honoring the current inward feather. It saves before and after checkpoints. Use Compare, Undo or Versions to review.
5. **Export original canvas** returns the fitted source PNG. **Download untouched upload** retrieves the actual original file, which may have different dimensions. A hand-drawn document establishes its original at the first saved checkpoint or render.

Manual import and the offline demo do all processing in the browser. Import checks dimensions but cannot tell if an external tool shifted the content. The pixel guarantee compares the current working image before import with the final composite outside the active mask. It does not compare the original upload's encoded bytes to a resized PNG.

## Clean and preview a sketch

Choose **Clean sketch** to compare your drawing with a black-and-white version. Orange markers flag open ends. Gap repair is optional. Applying creates checkpoints and clears the active selection. Saved masks stay aligned because the canvas keeps its framing.

**Generate** opens an offline demo by default. To test the job workflow, use Node.js 24 and leave the root server running. In another terminal run the following commands.

```sh
cd backend
npm ci
npm start
```

Open [Studio](http://127.0.0.1:4173/studio.html?new) and choose **Generate → Local backend**. Submit a drawing for a full preview or select a part first for a masked edit. The default mock provider needs no models or keys and does not perform AI inference. Review the preview before accepting. See the [backend guide](backend/README.md) for optional ComfyUI setup.

Run `npm test` at the root and `npm run check` inside backend. With both servers running in mock mode, Chrome and playwright-core available, run `node tests/check-integration.cjs` at the root. Set CHROME_PATH to use another Chromium executable.

For a static website, publish only `dist/`. Hosted visitors can use the editor and offline demo. The local API is enabled only from the two default loopback origins on port 4173. Keep the backend private.

## Local AI results

Follow the [model and workflow setup](backend/docs/REAL_AI_SETUP.md) first. With ComfyUI running on port 8188, start the backend from the `backend` directory with `npm run start:rtx2050` instead of the mock server. Open Studio on port 4173, choose **Generate → Local backend** and check the provider label before submitting.

One sneaker trial on an RTX 2050 with 4 GB VRAM and 12 GB system RAM used 20 sampling steps per job.

| Task | Inference size | Elapsed | Peak VRAM |
| --- | --- | ---: | ---: |
| Render sneaker from sketch | 576 × 384 | 31 s | 2.4 GB |
| Repaint the sole orange | 576 × 224 crop | 10 s | 2.2 GB |

The edit changed 117,847 pixels inside the mask and zero of 842,100 outside it on the 1200 × 800 canvas. The orange appeared on the forefoot and heel. Some midsole areas stayed light, and faint construction lines appeared in the background. This trial measures one design on one machine. Quality and timing for other products remain open questions.

## How a local edit works

```mermaid
flowchart TD
  A[Studio canvas and selection] --> B[Express API on loopback]
  B --> C[SQLite job queue]
  C --> D[ComfyUI inpainting on a crop]
  D --> E[Composite against original and check protected pixels]
  E --> F[Studio preview with feathered edges]
  F -->|Accept| G[Browser project and versions]
  F -->|Discard| H[Keep the existing canvas]
```

## Publishing the browser demo

Serve only the contents of `dist/` from a static host. The files are ready to serve without compilation or API keys. Keep the backend, model weights and job storage off the public host. The local API requires a loopback Studio origin. Visitors to the public site can try browser tools and the offline demo. For hosted inference, use the [Cloudflare Worker setup](CLOUDFLARE.md).

For Vercel, import the repository root with Node.js 24 and keep the project settings in [vercel.json](vercel.json). The build runs the public file checks and editor tests before publishing only `dist/`. The response headers restrict network requests to the site and local blob URLs. Standalone static hosts need equivalent headers configured separately.

The [verification workflow](.github/workflows/verify.yml) checks pull requests and pushes to the integration and main branches. It runs the public build checks, editor tests, backend type check and backend tests without a GPU. Review these results before promoting a preview.

Before publishing, test the homepage and `studio.html?new` directly. Load the lamp sample, preview a finish, undo it, export a PNG and reload the saved project. Confirm the hosted page makes no calls to a local inference service.

## How browser shading works

The browser shading model predicts the orientation of a curved surface inside an outline. It cannot infer the product category or generate photorealistic details. The sneaker, headphone, and chair images are pre-made AI illustrations. The five-stage presentation is illustrative. It does not create a 3D mesh.

1. The engine floods light pixels from the canvas edges, leaving bounded regions available for shading. An explicit selection overrides this step.
2. Four line sweeps measure the relative distance to opposite boundaries. A small multilayer perceptron maps those four features to three components of a surface normal.
3. A worker shades the estimated surface with a procedural finish. Tint remaps existing brightness and skips neural inference.
4. The compositor copies the original pixels first and changes only the nonzero mask region. A regression test checks every channel outside that mask.

The estimator learns from numerical samples on synthetic ellipsoids. Complex concave contours, connected shadows and fine texture can produce artifacts. Color selection follows connected pixels and tone changes, so physically touching details of the same hue may be grouped together. The brush offers direct control.

## Source and verification

The editable static application lives in `dist/`. The project has no bundler or framework runtime.

| File | Responsibility |
| --- | --- |
| `dist/index.html`, `dist/home.mjs` | Interactive comparisons, gallery and process playback |
| `dist/studio.html`, `dist/studio.mjs`, `dist/inspector.mjs` | Studio controls and orchestration |
| `dist/engine.mjs`, `dist/render-worker.mjs` | Region detection, model inference and shading |
| `dist/canvas.mjs`, `dist/viewport.mjs` | Pointer tools and view transforms |
| `dist/selection.mjs`, `dist/exchange.mjs` | Masks, feathering, protected compositing and file exchange |
| `dist/history.mjs`, `dist/versions.mjs` | Reversible tile patches and independent PNG snapshots |
| `dist/drafts.mjs`, `dist/projects.mjs`, `dist/backup.mjs` | IndexedDB autosave, project management and portable files |
| `dist/rendering.mjs` | Reusable worker |
| `dist/normals.mjs` | Trained weights used at runtime |
| `training/train.py` | Reproducible training and holdout evaluation |
| `tests/engine.test.mjs` | Automated tests for the editing engine |

```sh
npm test
```

The Node suite includes editor regressions in `tests/editor.test.mjs` and `tests/projects.test.mjs`. For optional browser checks with locally installed Chrome and Playwright Core, run the following from the project root. These checks use an isolated browser context, fulfill file requests from the checkout and require no AI service.

```sh
npm install --no-save --package-lock=false playwright-core
node scripts/check-studio.cjs
```

To retrain optionally, use a Python 3.12 virtual environment from the project root. This replaces the bundled weights.

```sh
python -m pip install -r training/requirements.txt
python training/train.py
npm test
```

The bundled model was fitted to 50,000 samples. On 5,000 separate synthetic samples the measured median normal error was 2.09° and the 90th percentile was 4.49°. These measurements do not establish accuracy on hand-drawn products.

The three design studies were created for this project. Local font subsets include their OFL notices in `dist/fonts/`.

## Product plan

See the [original plan](PLAN.md) for design goals and acceptance tests.
