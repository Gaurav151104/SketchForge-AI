# Magic Select V2 · stable regions

The 32 formerly held-out components are now a **regression set**. The earlier run at ae085a2 reproduced at 14.1% mean IoU with 29 failures. For Auto, 31 of 32 clicks returned V1. Mean leakage was 80.1%. A shallow gradient can connect a flat part to its surround before the original flood starts testing for jumps. V1 then accepts much of the neighbouring material. Conversely the original edge path can stop on a single texture rib (wheel rim, 1.3% IoU).

## Algorithm

The selector at 130bb7d keeps the public API, default V1 client, V1 for opened files, explicit edge option and manual corrections. Choose V2 Auto for the new path. Auto abandons the first flood once its spill cutoff is crossed. On uncertain seeds it scans a bucketed minimax flood, tracking the size of each completed component before progressively taller barriers open. It scores relative stability over the preceding 35% of levels and growth across the next level. The returned prefix excludes a partial level. Negative seeds can stop the search. Existing exclusion, transparency checks and seed-connected reconstruction still run.

If no clear fine-scale saddle appears, a separable box filter estimates local mean and standard deviation. Contrasts of those two statistics reduce sensitivity to individual ribs. The additional edge plane is lazy and weakly cached by immutable feature identity. At 1200 × 800 it costs 0.96 MB plus about 9.6 MB of temporary sums and byte planes. Failure to find a stable region retains the earlier proposal or V1. A second pass costs time. Multiple prompts can trigger multiple scans. The CPU generators yield in batches. No labels, product identifiers or click coordinates are embedded in the algorithm.

## Single-click results

Mean per component. The click, default sensitivity and zero offset are fixed. IoU is intersection over union, leakage is false positives divided by selected pixels, and BF1 matches both contours within three pixels at evaluation resolution. Failures are invalid masks or IoU below 50%. See [all 62 regression rows](SMART_SELECTION_RESULTS.md) for timing, memory and per-case comparisons.

| Split | Previous V2 IoU | Current IoU | Current failures |
|---|---:|---:|---:|
| Gallery development, 22 | 65.8% | 64.6% | 5 |
| Ellipses development, 8 | 91.0% | 90.9% | 1 |
| Procedural regression, 32 | 14.1% | 71.0% | 8 |
| New photo evaluation, 20 | 47.8% | 51.8% | 8 |

Procedural BF1 rose from 9.6% to 70.5% and leakage fell from 80.1% to 24.0%. The old split guided development. Its gain cannot estimate field accuracy. Fading seams, similar textures and highlights remain difficult. On the gallery, the pull loop fell from about 36% to 13.4%. Do not promote Auto by default.

### New photographic evaluation

Manual approximations of visible parts (polygon rings and ellipses) and clicks were committed in 9eaf220 before selector changes. No proposal was used to trace masks. Images were inspected for annotation. Scores were first computed after freezing the selector, without re-tuning. This small, single-annotator sample contains only four independent scenes. Eight clicks come from one coin photograph. Native resolution differs from the 1200 × 800 Studio fit. These are indicative engineering checks, with substantial uncertainty on thin parts.

| Method | IoU | BF1 | Leakage | Failures | Mean selection ms |
|---|---:|---:|---:|---:|---:|
| V1 | 47.0% | 42.1% | 28.5% | 10 | 13.9 |
| Previous V2 | 47.8% | 44.1% | 27.9% | 9 | 13.8 |
| Current V2 | 51.8% | 46.9% | 17.9% | 8 | 24.0 |

Excluding coins, the 12 remaining cases average 33.2% → 36.0% IoU against previous V2. The bottom-left coin supplies the largest improvement. Two other coins regress substantially. The spoon still fragments, the tripod edges blend with the background and embroidered patches split internally. A local edge detector cannot infer which surfaces form a semantic part. Use positive and negative points, brush corrections or V1 where necessary.

| Source / target | V1 IoU % | Old IoU % | New IoU % | New BF1 % | New leakage % | Route |
|---|---:|---:|---:|---:|---:|---|
| coffee / espresso | 48.1 | 90.8 | 90.8 | 67.5 | 0.6 | Edge 20 |
| coffee / spoon bowl | 2.2 | 2.2 | 2.2 | 5.9 | 97.8 | V1 |
| coffee / handle | 1.6 | 1.6 | 32.3 | 8.5 | 0.0 | Stable 10 |
| coffee / rim | 63.8 | 28.6 | 28.6 | 48.1 | 68.8 | Edge 20 |
| camera / camera body | 53.9 | 55.7 | 55.7 | 21.2 | 0.0 | Edge 32 |
| camera / centre post | 17.9 | 17.9 | 17.9 | 24.2 | 0.0 | V1 |
| camera / tripod leg | 20.2 | 20.2 | 20.2 | 26.4 | 70.4 | V1 |
| camera / pan handle | 11.4 | 13.5 | 13.5 | 55.9 | 85.3 | Edge 46 |
| astronaut / mission patch | 5.6 | 5.6 | 7.7 | 0.0 | 0.0 | Stable 78 |
| astronaut / name patch | 13.4 | 13.4 | 13.4 | 0.0 | 0.0 | V1 |
| astronaut / visor | 77.8 | 89.8 | 89.8 | 69.5 | 2.5 | Edge 28 |
| astronaut / zip tape | 33.1 | 59.7 | 59.7 | 71.0 | 28.2 | Edge 32 |
| coins / top left | 85.0 | 85.0 | 70.0 | 47.4 | 0.2 | Smooth 55 |
| coins / top right | 65.8 | 65.8 | 65.8 | 46.6 | 1.1 | V1 |
| coins / second left | 88.7 | 88.7 | 91.1 | 100.0 | 1.5 | Stable 89 |
| coins / second right | 83.0 | 61.5 | 61.5 | 68.3 | 0.0 | Edge 32 |
| coins / third left | 89.3 | 89.3 | 69.2 | 61.5 | 1.1 | Smooth 92 |
| coins / third right | 89.5 | 83.3 | 83.3 | 70.0 | 0.2 | Edge 32 |
| coins / bottom left | 3.2 | 3.2 | 83.5 | 79.9 | 0.7 | Smooth 71 |
| coins / bottom right | 86.6 | 79.7 | 79.7 | 66.5 | 0.4 | Edge 32 |

### Reproduction

Node 24.23, Windows CPU. Times vary with load. Regression table means exclude feature prep. The photo runner times one call per click in sequence and includes first-use costs such as lazy smoothing. The prior selector caches its own edge plane. Never compare these directly with browser wall time.

```sh
node --test tests/*.test.mjs
node tests/smart-selection-regression.mjs
node tests/smart-selection-regression.mjs /path/to/rgba
node tests/smart-selection-lab/evaluate-photos.mjs /path/to/rgba
```

The gate checks unit/worker tests, ellipses and all 32 procedural components. Photos require the directory argument. It never downloads inputs. To compare previous V2, place a local copy of dist/smart-selection-v2.mjs from ae085a2 next to that module as frozen.mjs and append ../../dist/frozen.mjs to the last command. Keep that scratch file untracked. See [original comparison commands](SMART_SELECTION_V2.md) for gallery inputs and report generation.

Use the original [scikit-image v0.22.0 data](https://github.com/scikit-image/scikit-image/tree/v0.22.0/skimage/data) PNGs from [the documented collection](https://scikit-image.org/docs/stable/api/skimage.data) including coffee (Rachel Michetti), camera, astronaut (NASA) and coins (Brooklyn Museum). Source photos are not redistributed. Decode without resizing or colour management as unpremultiplied RGBA8. SHA-256 checks guard the decoded inputs. Example conversion with an existing Pillow installation, in the input directory:

```python
from pathlib import Path
from PIL import Image
for name in ('coffee', 'camera', 'astronaut', 'coins'):
    with Image.open(name + '.png') as im:
        Path(name + '.rgba').write_bytes(im.convert('RGBA').tobytes())
```

## Verification limits

Chrome desktop at 1366, 768 and 320 CSS pixels ran with an embedded module worker and separately on fallback. Checked rapid selections, proposal switching, offset, positive and negative clicks, eraser, undo/redo, split, horizontal overflow, decoded opaque binary 1200 × 800 mask and 1680 × 1300 sheet blobs. The offline fixture rewrote import URLs, inlined gallery data and bundled the worker because loopback timed out. It intercepted export blobs before disk download. Native module transfer tests passed in Node. The ordinary HTTP worker path with production CSP, physical phones and the download dialog remain unverified. For a host with Playwright already available, serve dist on loopback port 8080 and run `node tests/smart-selection-lab/browser.cjs`. That harness also compares white mask pixels with UI coverage.

## Optional local neural experiment

[MobileSAM](https://github.com/ChaoningZhang/MobileSAM) has 9.66 million parameters, approximately 38.6 MB in FP32 or 9.7 MB as raw 8-bit weights before metadata, activations or runtime. Quantization accuracy and operator coverage need tests. [EfficientSAM](https://github.com/yformer/EfficientSAM) provides a second ONNX candidate. Both upstream repositories list Apache-2.0. Verify the particular checkpoint, redistribution terms and notices separately. No weights or runtimes were downloaded or tested.

Prefer an opt-in, locally supplied MobileSAM encoder and prompt decoder for the first experiment. Verify both graphs are present. Cache one embedding per image, map prompts through the padded input transform, resample logits back to source space, enforce alpha and clicks, and discard stale responses. Use [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html) inside a dedicated worker, testing WebGPU when supported and single-thread WASM where policy permits. Existing CSP may prohibit WASM compilation. Keep classical selection if runtime or CSP checks fail. Never weaken security or fetch runtime assets remotely. Require a fresh product-disjoint photo set, measured cold start, peak memory, click latency and multi-click IoU before adoption.
