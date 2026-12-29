# Material Mapping Studio

Serve the integration branch with these eight additions over HTTP, for example with
`python -m http.server 8080 --bind 127.0.0.1 --directory dist`.
Open http://127.0.0.1:8080/material-mapping.html. Keep the existing modules, gallery assets and same-origin module worker available. No server API, model, subscription or build step is needed.

Choose a gallery product or open a local image. The gallery starts with a region from pickArea. Check it with the overlay and brush or erase missing details. For precise work import an opaque 1200 × 800 black/white mask, with white for the selected region. Choose a swatch before applying a custom texture. Upload starts with white tint and zero procedural intensity. Increase intensity to mix grain back in. Adjust the split for inspection. Only a completed 1200 × 800 render can be saved. The PNG encoder receives the result ImageData directly. The split line, handles and overlay exist only on the display canvas.

PNG, JPEG and WebP inputs pass the existing presentation header checks before decoding (15 MiB, 8192 per side, 24 MP). Product imports use the shared white-backed fit. RGBA protection is relative to this working image. Custom textures retain alpha and are limited to 1024 on the longest side. Preset JSON stores versioned settings only (8 KiB maximum). Load the texture separately before restoring settings. Switching images resets selection history. Ten undo snapshots share unchanged buffers.

## Integrating the engine

```js
import { prepare, render } from './material-mapping-engine.mjs'
import { defaults, validatePreset } from './material-mapping-library.mjs'

const cache = prepare(image)
const recipe = validatePreset({ ...defaults('wood'), angle: 30, scale: 125 })
const pixels = render(cache, mask, recipe, null, 1)
const result = new ImageData(pixels, image.width, image.height)
```

Use immutable RGBA Uint8ClampedArray image data with width and height. Prepare again on source changes. Pass a Uint8Array of width × height bytes (0 or 255) and optionally a texture in the same RGBA format as image. The return is a fresh array. Scale is percent, angle in degrees about the centre. A seed offsets the pattern. The last mask and radius determine cached inner feather weights. Source alpha, transparent pixels and unselected bytes stay intact.

For UI use, instantiate material-mapping-worker.mjs as a module worker. Post {image, texture} once, then {id, mask, recipe, step} per edit. Send {texture:null} to clear it. Only accept the latest id from {id,pixels,ms} or {id,error}. Terminate on disposal. The worker yields between row groups to drop stale jobs. The same renderer with local=true cooperatively schedules on the main thread if workers fail. Initial analysis and feather changes can still block that fallback. Step 3 shades one sample per 3 × 3 block with full mask clipping. Step 1 restores detail after 220 ms idle or on change. Integrators should commit only step 1 to history. No Studio wiring is included.

## Appearance and tradeoffs

Ten existing Material Lab finishes supply grain through the public surface renderer with a neutral reference and mirrored tile cache. Cotton, velvet, chrome, wood, ceramic and marble add six procedural finishes. No imported texture pack is used. Repeat uses optional overlapping edges, which shorten the tile period. Mirror folds the coordinates. Bilinear sampling weights RGB by alpha to avoid transparent colour fringes.

Masked luminance relative to the selected mean retains shadows. Finite differences approximate normals, reduce grain near edges and steer directional gloss. Bright source highlights blend back toward white. Metallic bands, velvet rim light and perspective tilt are image-space approximations. Painted lines can look like relief, chrome cannot reflect the actual environment and perspective cannot wrap a curved object. High contrast textures may alias at small scales. Feathering can weaken narrow details.

## Verification

Run `node --test tests/material-mapping.test.mjs` and the frontend suite with `node --test tests/*.test.mjs`. The 25 mapping checks include all finishes, fixed-seed repeatability, alpha, protected pixels, transform and sampler math, invalid settings, fallback scheduling and cache invalidation. The tote handle, car wheel arches and phone bezel are synthetic geometry at 1200 × 800. These test cutouts and custom RGBA mapping, not photographic realism.

A local Chrome harness used bundled modules, a worker and embedded repository gallery images. No horizontal overflow or protected pixel changes were detected. One full worker pass per width took 61 ms (1366, sneaker carbon), 48 ms (768, headphones brushed aluminium) and 140 ms (320, chair denim). These are desktop viewport checks. Hosted module loading, physical phones and the actual download dialog were not verified. The headphone selection covers only part of the cup. V2 offers more subdued highlights in these examples and independent light and tiling controls. The original lab can give stronger highlights and is faster in two of the three full renders below.

### Warm render time in milliseconds

Node 24.23 on i5-12450HX, gallery product crops resized to 1200 × 800, pickArea tolerance 48 at the demo seeds. Compare Material Lab surface.render with preset('carbon') against render with defaults('carbon') using identical masks. Prepare once, warm each mode once, collect garbage with --expose-gc, then take the median of three calls excluding decoding, mask creation, transfer and display.

| Product and seed | Selected | Lab | V2 preview | V2 full |
|---|---:|---:|---:|---:|
| Sneaker (958,347) | 48,845 | 13.1 | 38.8 | 15.7 |
| Headphones (719,611) | 45,780 | 18.6 | 16.0 | 16.5 |
| Chair (624,514) | 327,371 | 66.5 | 29.8 | 83.5 |

Preview can cost more on sparse selections due to block searches. Cold runs and changes to mask or radius incur additional work. Peak process RSS was 158,872 KiB for the combined benchmark including Node and both engines. This is not isolated browser memory. Each output and cached luminance plane costs 3.84 MB, the mask copy and feather plane each 0.96 MB, excluding input, textures, history and canvas storage.
