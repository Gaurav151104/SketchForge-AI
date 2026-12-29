> Historical evaluation at ae085a2. See [current accuracy, photo cases and reproduction](SMART_SELECTION_ACCURACY.md) for the updated V2 Auto method. The comparison sheets below show the original run.

# Magic Select V2 · experimental

**Keep V1 available.** V2 improved the development gallery but regressed on a separate procedural test. Neither method reliably found low-contrast components there. There is no evidence yet of a photo accuracy gain. Leave Studio on its existing path.

[Full results for 62 cases](SMART_SELECTION_RESULTS.md) · [V1 API and demo basics](SMART_SELECTION.md) · [Continuation notes](SMART_SELECTION_HANDOVER.md)

## Comparison sheets

All eight sheets use actual benchmark masks. Blue indicates inclusion. The first column shows the annotation with an orange click. Use the full-size JPEG for narrow parts. The JPEGs are illustrations of measurements made on the full-resolution binary masks.

| Split | Files |
|---|---|
| Gallery development | [Sneaker](SMART_SELECTION_SNEAKER.jpg) · [Headphones](SMART_SELECTION_HEADPHONES.jpg) · [Chair](SMART_SELECTION_CHAIR.jpg) |
| Synthetic development | [Eight stress cases](SMART_SELECTION_STRESS_TESTS.jpg) |
| Held out | [Sneakers and cars](SMART_SELECTION_TEST_1.jpg) · [Bags and headphones](SMART_SELECTION_TEST_2.jpg) · [Furniture and electronics](SMART_SELECTION_TEST_3.jpg) · [Watches and household](SMART_SELECTION_TEST_4.jpg) |

## Reading the results

| Split | Wand IoU | V1 IoU | V2 auto IoU | V2 boundary F1 | V2 failures | V2 mean cached |
|---|---:|---:|---:|---:|---:|---:|
| 22 gallery parts | 43.6% | 45.4% | 65.8% | 57.2% | 5/22 | 30.16 ms |
| 8 ellipses | 60.6% | 87.3% | 91.0% | 87.5% | 1/8 | 178.74 ms |
| 32 procedural test parts | 11.6% | 15.0% | 14.1% | 9.6% | 29/32 | 278.87 ms |

Gallery leakage fell from 46.2% to 9.5%. The headphone hinge went from 2.3% to 82.1% IoU and the front cushion from 22.0% to 92.3%. Chrome rails, the pull loop and the lace tab remained incomplete. Upholstery ribs still create false internal edges. On the ellipse with a highlight, the gradient method crossed a bright stripe where V1 stopped. The invisible ellipse has no visual signal. Even perfect results on the other seven with that full-frame prediction would average only about 91.0%.

The test set used different geometry, shading, texture and a one-pixel blur. It was fixed at commit `e895242`. The selector was frozen at `3597a9a` before test scoring. There was no parameter adjustment or per-case choice using test labels. V2 auto routed 31 of the 32 test clicks to V1. On the remaining wheel rim it selected a small fragment, falling from 30.3% to 1.3% IoU. V1 and V2 each failed 29 cases. A slight decline in leakage hides severe underselection on the rim. Frequent fallback also pays for two searches. These crops are intentionally challenging, correlated by rendering style and inadequate for estimating a population success rate. The result informs the decision to keep V1 as the default for opened files. All tables still report the frozen algorithm, including the regression.

## Demo and API

Serve locally from the repository root with `python -m http.server 8080 --bind 127.0.0.1 --directory dist` and visit `http://127.0.0.1:8080/smart-selection.html`. Try the front cushion of Forma Headphones. Click either timed thumbnail to make it active. New gallery studies start on V2 Auto. Local files start on V1. V2 Edges bypasses the automatic V1 decision. The standalone demo computes both for comparison. It never sends a user image off device.

- Select Overlay, Boundary or Mask and move the original slider. The orange contour with white keyline is for display only. Inset or expand the V2 proposal by up to four pixels before combining it. Sensitivity changes the flood ceiling and jump threshold. Growth need not be monotone when auto switches methods.
- Positive and negative prompts revise the current proposal. Add and Subtract compare both methods against the **same previously committed base**. Comparison PNG saves the original, active mask preview, and both overlays with elapsed times. Export mask produces the binary image. Brush edits finish a proposal and hide its comparison. Undo restores it.
- Thumbnails time the two selection passes separately. The first V2 pass can include its extra edge cache. Total includes shared preparation on a cold request and both passes. Fallback times include cooperative waits. These are distinct from the Node benchmark.

V1's engine exports and default client behavior are unchanged. In a caller using one immutable image per client, opt in explicitly.

```js
import { createSelector } from './smart-selection-client.mjs';

const selector = createSelector(imageData);
try {
  const proposal = await selector.run({
    version: 2, candidate: 'auto', offset: 0, sensitivity: 50,
    points: [{ x: 556, y: 528 }], compare: true
  });
  // proposal.mask and proposal.baseline.mask are independent Uint8Arrays.
  // Show both and commit the user's choice only after checking the image revision.
} finally {
  selector.dispose();
}
```

Reuse the client across clicks and dispose on teardown or image change. Omit `compare` to avoid a second reference computation. Omit `version` for V1. Superseded calls reject with AbortError. Existing module workers transfer the masks, cache one prepared image and terminate on active cancellation. Replacement workers rebuild the cache. Without Worker, both methods yield chunks on the main thread. Main-thread scheduling, drawing and allocation can still delay frames.

## Design and experiments

A positive click seeds a four-neighbour graph. Local cost uses central luminance gradients plus red and blue residuals to protect equal-luminance seams. The new channel costs one byte per pixel and is weakly keyed to the prepared image. A 256-bucket queue floods vertices in order of minimum possible maximum barrier on the path. A vertex can be marked on insertion because entry cost depends on its own barrier and the nondecreasing flood level. The accepted queue prefix stops before a sharp area increase after growth has flattened. Saturated surfaces have more tolerance. A uniform-corner check protects flat backdrops while allowing a highlight ramp to pass through the same colour.

A 17 × 17 clipped texture estimate, chroma, area and flood level route risky proposals to V1, especially narrow saturated parts or large spills. This is a heuristic. It cannot determine true mask quality at runtime. An accepted basin can extend one pixel toward a local ridge. Four short opposing rays repair enclosed, low-difference speckles. Long or strongly contrasting gaps and transparent pixels are protected. Very small real holes can still shrink. Optional morphology moves the boundary one four-connected layer at a time. Negative points compete inside the union, with exclusion winning distance ties. Seeded reconstruction removes disconnected islands. Warnings cover tiny regions, large coverage, weak edges, image contact and multiple components. These are review prompts, not calibrated probabilities.

For N pixels and P positive prompts the main cost is O(PN), plus bounded morphology. Two 32-bit arrays, visited and mask use about 10N bytes of scratch and output combined. The borrowed RGBA, four cached V1 channels, V2 channel, worker clone, extra V1 scratch, comparison mask and bounded UI history are additional. The four-megapixel V1 input limit remains. A cooperative yield cannot interrupt an individual typed-array allocation.

| Approach | Evidence and decision |
|---|---|
| Studio RGB/hue wand, V1 region growth | Re-ran both using the original prompts and gallery preprocessing. Retain V1 for colour continuity on wires, grain and uncertain large basins. |
| CIELAB | Four-connected D65 CIE76 flood with a fixed distance of 18 reached 41.5% gallery IoU and 35.7% BF1. An absolute seed distance alone cannot follow many highlights. This is one control, not a general comparison of colour spaces. |
| Graph flood and [marker watershed](https://docs.opencv.org/4.x/d3/db4/tutorial_py_watershed.html) | Edge candidate alone measured 54.2% gallery IoU and 47.1% BF1. Automatic routing plus the same refinement measured 65.8% and 57.2%. This is seeded immersion with an area stop, not a full watershed partition. |
| Multi-scale and texture | Exploratory development sweeps used luminance box radii 0, 1, 2, 4 and 7. Broad smoothing merged thin leads and feet. A prototype blending a radius-6 gradient with the fine gradient reached 37.2% gallery IoU. Kept fine barriers and larger local texture statistics. The exploratory prototypes are not part of the reproducible controls below. |
| [Graph-based regions and SLIC](https://scikit-image.org/docs/stable/api/skimage.segmentation.html) | Reviewed graph component merging and colour-position clustering. A premerged region can straddle a cable or narrow seam. A pixel graph avoids a superpixel size choice. No SLIC runtime measurements. |
| [GrabCut and graph cuts](https://www.microsoft.com/en-us/research/publication/grabcut-interactive-foreground-extraction-using-iterated-graph-cuts/) | Iterative foreground and background fits with a cut are promising for multiple labels. A single interior click gives limited background evidence. No max-flow solver or iterative model was benchmarked. |
| [MobileSAM](https://github.com/ChaoningZhang/MobileSAM), [EfficientSAM](https://github.com/yformer/EfficientSAM), [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) | Reviewed prompt embeddings, WASM fallback and optional WebGPU. Both code repositories list Apache-2.0. The [runtime](https://github.com/microsoft/onnxruntime/blob/main/LICENSE) is MIT. Weight rights, conversion provenance, operator coverage, GPU availability and CSP compatibility require separate checks. No model, runtime download, GPU path, CSP change or inference measurement. |

The shipped modules have no new third-party dependencies. Local evaluation used existing Pillow 13.0.0 (MIT-CMU) for the original gallery preprocessing. Optional sheet export used Sharp 0.35.6 and the smoke test targets Playwright, both Apache-2.0 packages. None are bundled. Image inputs are existing repository illustrations and original generated fixtures. No third-party photos were imported or relicensed.

## Reproduction

Run Node 20+ from the root. Measurements used Linux Node 24.24.0. Put the three RGBA8 files from the [V1 reproduction snippet](SMART_SELECTION.md#reproduction-and-checks) in a temporary directory, with names `0.rgba`, `1.rgba` and `2.rgba`. Use the same Pillow bilinear resize to 1200 × 800. Browser resampling can differ. The following shell commands assume that directory is in `$DATA`.

```sh
npm test
node --test tests/smart-selection*.test.mjs
node tests/smart-selection-benchmark.mjs "$DATA/0.rgba" "$DATA/1.rgba" "$DATA/2.rgba"
for split in gallery synthetic heldout; do
  for method in wand v1 v2; do
    SAVE_MASKS=1 node tests/smart-selection-lab/compare.mjs "$method" "$split" "$DATA"
  done
done
node tests/smart-selection-lab/compare.mjs lab gallery "$DATA"
node tests/smart-selection-lab/compare.mjs edge gallery "$DATA"
```

The following optional commands regenerate tracked reports and sheets. Omit SAVE_MASKS above if skipping the JPEGs. Never commit raw working files.

```sh
node tests/smart-selection-lab/report.mjs "$DATA"
node tests/smart-selection-lab/sheets.cjs "$DATA"
```

Each method and split has an isolated process. Every case uses a single positive point, tolerance 48 for the wand, sensitivity 50 and zero offset otherwise. V2 uses Auto. Each measured selection runs once after feature preparation, including any auto fallback, excluding scoring, I/O, transfer and rendering. There is no JIT warm-up guarantee. Mean and nearest-rank p95 vary with CPU load. The earlier 17.89 ms V1 figure was measured elsewhere. Peak RSS is the Linux process high-water mark including fixtures, mask metrics, the JS runtime and garbage collection. It cannot isolate engine memory or predict a device's peak.

Scores are unweighted per-case means. IoU divides overlap by union. Dice is twice overlap divided by the sum of areas. Boundary F1 is the harmonic mean of precision and recall of inner four-neighbour boundaries matched within Euclidean distance 3 px. Leakage is false positives divided by selected pixels. A failure is an error, invalid result or IoU below 0.50. No runtime errors occurred. Gallery polygon labels are approximate and multiple parts share an illustration. Do not pool splits or tune against the test rows.
