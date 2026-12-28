# Magic Select

See the [experimental V2 comparison](SMART_SELECTION_V2.md) for the current standalone demo, results and limitations. The following sections describe V1.

Open `/smart-selection.html` on a static HTTP server rooted at `dist/`. For example, from the checkout run `python -m http.server 8080 --bind 127.0.0.1 --directory dist`. Serve .mjs as JavaScript. Direct file opening does not support the module graph in common browsers.

This is classical, prompt-guided image segmentation. It has no learned weights, category rules, network inference, account access, telemetry or persistence. A click describes the visible material around a pixel. It cannot infer the name, purpose or hidden shape of a part.

## Review workflow

1. Open a PNG, JPEG or WebP, or choose a gallery study. The upload uses the board header validator (15 MiB, 24 MP, 8192 px per side) and Studio's aspect-preserving image reader. Gallery crops fill the 1200 × 800 canvas. This demo does not include Studio's extra gallery margins.
2. Click with New region. Adjust sensitivity from 0 to 100. Higher values permit larger tone changes and crossings. Include point adds a seed to the active proposal. Exclude point competes inside it. Click inside spill, since a negative outside the proposal has no effect. Up to 16 points are allowed. The last point at a coordinate wins.
3. Add or Subtract starts a new proposal combined with the preceding mask. Additional points and sensitivity revise only the latest proposal, including when subtracting. Warnings refer to that proposal. Coverage always describes the resulting mask.
4. Brush + and Brush − commit the proposal and draw directly in binary pixels. Use Undo to return to its prompts. Arrow keys aim on the focused canvas, Shift moves 20 pixels, Enter or Space applies the tool. The slider reveals the unmodified original from the left.
5. Export saves an opaque monochrome PNG, white selected and black protected. Neither point markers nor feathering enter the PNG. Reset clears mask history. Switching images also clears it. No changes reach Studio.

## Architecture and alternatives

The branch started at PR #20 head `1a3dbd9a3a240240f57b5f687dc2fcec2cd7c80b`. Studio pickArea uses tolerance 48 from inspector.mjs. The demo imports existing coverage, composition, PNG, gallery and validation helpers. The only new public assets are HTML, CSS and ES modules. It uses the existing fonts and mark.

| Option | Download and memory | Browser and reuse considerations |
|---|---|---|
| [MobileSAM](https://github.com/ChaoningZhang/MobileSAM) | [38.8 MB PyTorch checkpoint](https://github.com/ChaoningZhang/MobileSAM/blob/master/weights/mobile_sam.pt). 9.66M parameters imply roughly 38.6 MB FP32 weights alone. | Prompt encoder and mask decoder could reuse image embeddings. Needs a validated browser conversion, runtime and weight review. Repository is Apache-2.0. |
| [EfficientSAM-Ti](https://github.com/yformer/EfficientSAM) | [39.1 MB checkpoint](https://github.com/yformer/EfficientSAM/blob/main/weights/efficient_sam_vitt.pt). Runtime tensors, intermediate activations and conversion copies are extra. | A compact prompted alternative. Repository is Apache-2.0. Neither checkpoint size is an ONNX transfer or peak memory measurement. |
| [FastSAM](https://github.com/CASIA-IVA-Lab/FastSAM) | Small variants still need a detector, candidate masks and postprocessing. No artifact selected or downloaded. | An instance-first approach can miss a subcomponent. AGPL licensing requires review of distribution and network-source obligations before adoption. |
| [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html) | [MIT runtime](https://github.com/microsoft/onnxruntime) plus separate model, JS and WASM assets. Exact transfer varies by build. | WASM offers broad CPU support. [WebGPU](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) needs supported operators, adapters and secure contexts. A GPU path still needs fallback. Current [script policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src) restricts WASM compilation. No relaxation proposed. |
| JavaScript worker | No additional runtime or weights. See measured allocations below. | CPU typed arrays and standard Canvas APIs. A cooperative main-thread fallback handles unavailable workers. |
| Hybrid, deferred | Would add weights and session memory to the current pipeline. | With approval, compare a cached prompt embedding and local contour refinement against held-out images. Retain the same mask contract. |

[Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) generally permits commercial use under its terms, including attribution and notices on redistribution. The runtime license cannot grant model rights. Verify the exact weight license, upstream inputs and conversion provenance before shipping. No ML artifact or third-party runtime was downloaded for this feature.

## Engine and lifecycle

- Preparation caches luminance, local texture (mean absolute neighbour contrast) and horizontal/vertical colour edges. A 5 × 5 seed neighbourhood estimates noise. A four-connected queue uses a seed-relative colour bound, hue for saturated materials, local edge costs and a longer gradient check on smooth surfaces. Global bounds limit gradual drift.
- Each positive seed grows independently. Negative and positive fronts then compete by shortest four-connected distance inside the candidate union. Ties favour exclusion. This geometric split can cut across a real part. It is not a learned boundary estimate.
- One synchronous cleanup removes interior single-neighbour spurs and fills isolated opaque, low-contrast pinholes. Explicit seeds are protected. A final traversal reconstructs only seeded components. Thin endpoints can be shortened. Warnings flag large masks, weak boundaries, tiny regions, multiple components or frame contact. These are inspection hints, not probabilities.
- Work is O(P × pixels) for P positive prompts plus linear cleanup. The worker borrows one structured clone, reuses features and transfers a new Uint8Array result. Superseding an active worker terminates it and loses that cache. Idle revisions retain it. The fallback checks cancellation between chunks and yields after roughly 6 ms, without a hard frame guarantee. UI history is bounded to 12 earlier states.
- Create one client per immutable image revision. Dispose it on edit, project switch or teardown. Ignore AbortError. Never transfer Studio's only image buffer or derive the final selection from preview alpha.

```js
import { createSelector } from './smart-selection-client.mjs';
import { combine } from './selection.mjs';

const selector = createSelector(doc.image);
const result = await selector.run({
  points: [{ x: 412, y: 238 }, { x: 387, y: 215, negative: true }],
  sensitivity: 50
});
// In the Studio integration, check that the same document revision is active.
const next = combine(doc.mask, result.mask, 'add');
preview(next, doc.feather);
// On explicit approval call commit({ mask: next }).
// selector.cancel() abandons work. selector.dispose() ends this revision.
```

The lead developer can add a link to ./smart-selection.html or call the client inside Studio's pick handler. Convert pointer positions through the existing viewport, clamp and floor to image coordinates. Use the existing history, feather and protected compositing paths. No Studio, deployment, service or auth file is changed. Run the new tests explicitly because the npm script enumerates files.

## Evaluation

Node 24.23.0 on Windows, i5-12450HX. One serial run at 1200 × 800, same input and click per method, no manual refinement. IoU is intersection divided by union. Spill is false positives divided by selected pixels, lower is better. BF is the harmonic mean of boundary precision and recall using four-neighbour inner edges and a Euclidean three-pixel matching radius. Metrics are per-case macro averages. Timing excludes file decoding, metric computation and UI. Timing samples include JIT and GC variation. P95 uses nearest rank.

| Cases | Algorithm | IoU | BF | Spill | Mean click | P95 click |
|---|---|---:|---:|---:|---:|---:|
| 22 gallery | Studio wand | .436 | .401 | .487 | 3.38 ms | 11.09 ms |
| 22 gallery | Magic Select | .454 | .424 | .462 | 17.89 ms | 42.40 ms |
| 8 synthetic | Studio wand | .606 | .460 | .359 | 12.85 ms | 22.68 ms |
| 8 synthetic | Magic Select | .873 | .835 | .090 | 34.52 ms | 81.15 ms |

Gallery preparation cost 22.8, 22.9 and 23.3 ms respectively. In a separate Node allocation probe using process.memoryUsage().arrayBuffers on an opaque 960,000-pixel image, preparation added 3,840,000 bytes and selection added 5,760,000 bytes after allocation. The worker's source clone costs another 3,840,000 bytes. Full benchmark process peak RSS was 111,748 KiB including inputs, truth, metrics, Node and both algorithms. This is not a browser memory measurement. The UI also retains canvases, the source and history.

### Gallery illustrations

The project README identifies the three studies as created for SketchForge. I manually traced polygons on the unsegmented images before running either method. These references are independent of algorithm output but approximate, especially at thin wires and highlights. Rows 1–8 are the sneaker, 9–16 the headphones and 17–22 the chair. Multiple clicks share three images. I tuned thresholds after seeing preliminary scores. Treat results as development measurements, not an independent validation set. No rights-cleared real photograph set with independent labels was available in the checkout. Cars, handbags and other electronics remain unvalidated.

| Component | Wand IoU | Wand BF | Wand spill | Magic IoU | Magic BF | Magic spill | Wand ms | Magic ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| heel frame | 0.684 | 0.425 | 0.305 | 0.686 | 0.437 | 0.303 | 5.268 | 42.397 |
| pull loop | 0.181 | 0.398 | 0.818 | 0.181 | 0.396 | 0.818 | 6.81 | 40.217 |
| heel insert | 0.885 | 0.802 | 0.096 | 0.896 | 0.823 | 0.067 | 0.927 | 16.253 |
| toe panel | 0.772 | 0.23 | 0.034 | 0.773 | 0.235 | 0.027 | 3.87 | 10.827 |
| lace tab | 0.215 | 0.234 | 0.011 | 0.214 | 0.232 | 0.011 | 0.688 | 2.739 |
| front tread | 0.822 | 0.836 | 0.117 | 0.819 | 0.827 | 0.113 | 0.358 | 1.656 |
| arch insert | 0.745 | 0.572 | 0.209 | 0.755 | 0.569 | 0.209 | 0.457 | 2.305 |
| heel tread | 0.857 | 0.901 | 0.109 | 0.854 | 0.901 | 0.1 | 0.584 | 2.51 |
| right lead | 0.75 | 0.98 | 0.24 | 0.756 | 0.977 | 0.234 | 0.605 | 13.231 |
| left lead | 0.752 | 0.972 | 0.207 | 0.764 | 0.956 | 0.206 | 0.765 | 4.603 |
| hinge | 0.021 | 0.103 | 0.979 | 0.023 | 0.104 | 0.977 | 3.889 | 22.969 |
| upper shell | 0.176 | 0.112 | 0.819 | 0.507 | 0.259 | 0.437 | 3.708 | 10.168 |
| headband pad | 0.631 | 0.272 | 0.355 | 0.763 | 0.451 | 0.186 | 1.356 | 25.45 |
| left bracket | 0.027 | 0.054 | 0.973 | 0.032 | 0.056 | 0.968 | 7.657 | 52.943 |
| front cushion | 0.209 | 0.155 | 0.788 | 0.22 | 0.171 | 0.775 | 7.065 | 24.656 |
| cup face | 0.449 | 0.255 | 0.284 | 0.467 | 0.293 | 0.08 | 1.149 | 8.432 |
| front bolster | 0.398 | 0.28 | 0.602 | 0.398 | 0.275 | 0.602 | 13.371 | 30.459 |
| top cushion | 0.236 | 0.38 | 0.764 | 0.236 | 0.379 | 0.764 | 11.093 | 30.767 |
| front foot | 0.268 | 0.243 | 0.729 | 0.288 | 0.267 | 0.697 | 0.43 | 2.365 |
| rear foot | 0.206 | 0.206 | 0.79 | 0.217 | 0.217 | 0.77 | 0.7 | 2.292 |
| front sled | 0.163 | 0.165 | 0.798 | 0.123 | 0.228 | 0.824 | 2.903 | 14.129 |
| rear sled | 0.139 | 0.238 | 0.697 | 0.012 | 0.267 | 0.988 | 0.798 | 32.269 |

### Synthetic stress cases

Exact ellipse masks with different background contrasts, a luminance ramp, a highlight stripe, periodic texture, a thin rim and a deliberately invisible boundary. This tests specific cues rather than category recognition.

| Component | Wand IoU | Wand BF | Wand spill | Magic IoU | Magic BF | Magic spill | Wand ms | Magic ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| neighbours | 0.283 | 0 | 0.717 | 1 | 1 | 0 | 22.677 | 31.661 |
| white | 0.283 | 0 | 0.717 | 1 | 1 | 0 | 21.025 | 27.345 |
| black | 0.283 | 0 | 0.717 | 1 | 1 | 0 | 18.827 | 30.405 |
| shadow | 1 | 1 | 0 | 0.997 | 1 | 0 | 6.012 | 25.976 |
| reflection | 0.714 | 0.679 | 0 | 0.71 | 0.678 | 0 | 3.752 | 22.893 |
| weave | 1 | 1 | 0 | 0.999 | 1 | 0.001 | 5.13 | 28.136 |
| thin rim | 1 | 1 | 0 | 0.997 | 1 | 0 | 6.213 | 28.624 |
| invisible | 0.283 | 0 | 0.717 | 0.283 | 0 | 0.717 | 19.157 | 81.145 |

The largest practical gain was avoiding some spread from the headphone shell into the cups. Chrome still showed spill along the headband. Both methods join orange chair cushions. Magic Select severely missed the rear sled and hinge. Flat invisible boundaries are ambiguous. The selector is slower than the existing wand. Keep the wand available and require human review before edits.

### Reproduction and checks

Run `npm test` and `node --test tests/smart-selection.test.mjs`. For synthetic cases alone run `node tests/smart-selection-benchmark.mjs`. To include gallery cases, pass three headerless RGBA8 files in catalog order. The following preprocessing was used on the evaluation machine with its existing Pillow installation. It is optional and adds no application dependency.

```python
from pathlib import Path
from PIL import Image
pairs = Image.open('dist/assets/pairs.webp')
images = [Image.open('dist/assets/shoe.webp'), pairs.crop((768,0,1536,512)), pairs.crop((768,512,1536,1024))]
for i, image in enumerate(images):
    Path(f'{i}.rgba').write_bytes(image.convert('RGBA').resize((1200,800), Image.Resampling.BILINEAR).tobytes())
```

Run `node tests/smart-selection-benchmark.mjs 0.rgba 1.rgba 2.rgba`. Do not commit the raw files. Browser interpolation can produce different boundaries.

Chrome was exercised with an offline test bundle because the sandbox blocked loopback HTTP. The fixture embedded gallery bytes, combined the modules and used a local bundled worker. At 1366, 768 and 320 px it checked overflow, rapid clicks, brush, undo/redo, the split view and decoded 1200 × 800 opaque binary PNGs. First worker compute times were 61, 47 and 81 ms on different images, including feature preparation. Fallback was also exercised. The Node test loads the actual worker module through a message adapter. The final HTTP module graph, host headers, other browsers and real touch devices still need a staging smoke test. No deployment was performed.
