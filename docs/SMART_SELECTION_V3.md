# Magic Select V3 · experimental

**Keep V1 and V2 available.** V3 improved average single-click IoU on the new split by 2.7 percentage points over V2. It missed every aspirational target at Studio scale or on the accuracy trial. Do not enable it automatically for customer work.

## Use and integration

Open smart-selection.html from a static server. Choose V3 Auto + local fit under Candidate. Click the intended part. Use Include point inside a missed region or Exclude point inside spill. Adjust boundary sensitivity to change the growth ceiling and relative preference for larger components. Inset or expand moves the boundary by up to four pixels. Inspect the mask, undo a bad correction, switch to V2 or finish with the brush. Confidence is a heuristic about the current region before manual edits, not a probability.

```js
import { createSelector } from './smart-selection-client.mjs'
const client = createSelector(image)
try {
  const result = await client.run({
    version: 3, candidate: 'smart', compare: true, sensitivity: 50, offset: 0,
    points: [{x: 142, y: 84}, {x: 160, y: 84, negative: true}]
  })
  // result.mask is independent and uses 0 and 255. Inspect result.warnings,
  // result.confidence and result.baseline.mask before applying a change.
} finally {
  client.dispose()
}
```

Reuse one client for an immutable image until replacement. Omitted version stays V1. Pass version 2 with auto, edge or classic for existing behavior. Version 3 supports smart, contour (no neural pass) and graph (prefer the graph when available). Comparison returns V1 and the active proposal with v1Ms and v3Ms. Thread cancellation and fallback use the existing client. No Studio edits.

## Failure analysis and development

Earlier four-photo set, now development only. Single click IoU and original leakage are percentages. Diagnoses reflect observed masks and local image structure.

| Failed V2 part | V2 IoU | Leakage | V3 IoU | Observed problem |
|---|---:|---:|---:|---|
| Spoon bowl | 2.2 | 97.8 | 59.4 | Highlights split the metal while dark reflections connect to the saucer. Link costs recover more of the perimeter. |
| Cup handle | 32.3 | 0 | 37.6 | The shadowed underside and glossy face form different colour regions. |
| Cup rim | 28.6 | 68.8 | 30.7 | Inner and outer porcelain have similar colours. A single seed gives little information about the intended ring. |
| Centre post | 17.9 | 0 | 21.0 | The bright vertical highlight isolates a narrow strip. |
| Tripod leg | 20.2 | 70.4 | 19.4 | A diagonal rail crosses textured grey ground with similar brightness. V3 regressed. |
| Pan handle | 13.5 | 85.3 | 14.1 | The thin boundary weakens at its junction with the camera. |
| Mission patch | 7.7 | 0 | 9.7 | Lettering and stitching separate internal pieces more strongly than the patch perimeter. |
| Name patch | 13.4 | 0 | 25.5 | Fine lettering and folds in shadow fragment the fabric. |

Development mean IoU across 20 clicks was 51.8% for V2, 52.6% for an RGB SLIC-style majority vote on V2, 52.6% for the graph option, 59.9% for automatic ranking without local fit and 63.2% with fit. SLIC erased the centre post entirely. Its prototype stays in the lab. It uses four local k-means iterations without a connectivity cleanup, inspired by [Achanta et al.](https://infoscience.epfl.ch/entities/publication/2dd26d47-3d00-43eb-9e31-4610db94a26e).

V3 constructs a four-neighbour pixel graph with distinct directional costs from immediate contrast and a wider RGB difference normalized by local texture. A bucket queue grows connected regions at increasing bottleneck cost. Completed regions compete on boundary support, shape, area and image-edge contact. Negative prompts stop a flood before it reaches an excluded seed. V2 supplies a second adaptive proposal and a fallback. Size and score checks limit replacements by larger surrounding objects. A weighted neighbour vote snaps the boundary. Seed reconstruction retains only prompted components and respects transparency. This favors closed outlines and can penalize thin or perforated shapes.

The browser-local fit is a 7-input, 8-hidden-unit tanh network with sigmoid output, trained for 4096 deterministic updates on the current proposal. It uses RGB, texture, position and bias. It only reclassifies the boundary band. It has no object knowledge and can reinforce mistakes. Weights are discarded after each call. No pretrained downloads, remote inference or committed weights. [MobileSAM](https://github.com/ChaoningZhang/MobileSAM) remains an untested alternative requiring separate approval and compatibility checks.

## Frozen product trial

[Ten licensed photos and credits](../tests/smart-selection-lab/products/README.md), five components each, 360 pixels on the long side. Masks were traced manually from the photos without model predictions. One annotator, approximate outlines, no independent second review. Inputs, initial clicks and correction rule frozen at 2800f8c. Selector frozen at 023219b before the first product run. There was no tuning on these results. Treat the published set as regression data from now on.

All versions use default sensitivity and zero offset. The corrected condition adds up to two simulated clicks at the deepest error pixels, with the reference deciding include or exclude. The placement rule is identical, but corrections depend on each method's prior errors. Keep the final result even if worse. These oracle corrections are unavailable in production. Each click is weighted equally, with correlated samples within each photograph. BF1 uses a three-pixel radius, which is relatively generous on these small images. Leakage equals false positives divided by selected area. Failure means IoU below 50%.

| Method | IoU % | BF1 % | Leakage % | Failed / 50 | Mean ms | p95 ms |
|---|---:|---:|---:|---:|---:|---:|
| V1 single | 37.7 | 40.5 | 41.4 | 34 | 2.2 | 6.8 |
| V2 single | 48.7 | 52.4 | 28.0 | 25 | 2.2 | 5.9 |
| V3 single | 51.4 | 52.6 | 20.5 | 23 | 16.9 | 26.4 |
| V1 corrected | 49.8 | 51.2 | 37.8 | 26 | 3.0 | 8.5 |
| V2 corrected | 57.3 | 60.6 | 26.5 | 18 | 6.7 | 13.9 |
| V3 corrected | 58.6 | 60.8 | 21.4 | 20 | 17.5 | 33.8 |

The corrections lowered V3 IoU on 23 cases. V2 had fewer corrected failures. In particular the laptop trackpad fell from 87.3% on V2 to 7.7% on V3 before correction. Strong confidence still failed on 3 of 14 clicks, moderate on 5 of 15 and low on 15 of 21. Review every result.

![Shoes, cars and furniture](SMART_SELECTION_V3_1.jpg)

![Electronics, headphones, watch and bag](SMART_SELECTION_V3_2.jpg)

These comparison sheets were rendered from measured masks. They show selected successes and failures. The orange dot marks the original click. The final panel uses simulated corrections. Photo licenses and source attribution are in the [fixture manifest](../tests/smart-selection-lab/products/README.md).

## Performance and verification

Node 24.23 on Windows. Selection times exclude initial feature preparation, UI overhead and image transfer. A warm-up precedes each first click. Corrected timings cover the final call only. Combined benchmark peak RSS was 126,644 KiB, including Node, all methods, fixtures and scoring. At 1200 × 800 the V3 load test used the same images with nearest-neighbour enlargement and white padding, warming once per photo. Mean 325.4 ms, p95 522.2 ms, only 6/50 below 150 ms and 126,544 KiB peak process RSS. These figures vary with host load and do not measure isolated browser memory.

Chrome offline fixture checks passed at desktop viewport widths 1366, 768 and 320. The fixture bundled modules, embedded gallery art, used an embedded module worker at 1366 and 320, and disabled Worker at 768. It exercised rapid clicks, candidate switching, confidence, inset, positive and negative refinement, erase, undo/redo, horizontal overflow, comparison blob dimensions and decoded PNG equality to the binary preview at every pixel. Single observed comparison times were 306, 526 and 1649 ms respectively. These include the V1 comparison. Physical mobile devices and download dialogs remain unverified.

The standalone HTTP test fetched seven unbundled modules with Node HTTP/1.1 over local IPC and evaluated them in a worker thread. TCP loopback returned EACCES. Direct Chrome HTTP loading under normal hosting CSP remains unverified. The existing Playwright smoke script is extended for that test and was not run here.

## Reproduction

```sh
node --test tests/*.test.mjs
node tests/smart-selection-regression.mjs
node tests/smart-selection-lab/evaluate-products.mjs ./product-results
node tests/smart-selection-lab/studio-speed.mjs
node --experimental-vm-modules tests/smart-selection-lab/http-worker.mjs
node tests/smart-selection-lab/alternatives.mjs /path/to/legacy-rgba
```

Use a new output directory for masks and products.json. See [legacy photo instructions](SMART_SELECTION_ACCURACY.md) for the optional development data.

## All 50 cases

First six numeric columns are IoU percentages. Plus indicates simulated corrections. BF1, leakage and confidence refer to V3 single click.

| Component | V1 | V2 | V3 | V1+ | V2+ | V3+ | BF1 | Leakage | Confidence |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| runner / rear stripe | 83.4 | 82.5 | 89.8 | 90.4 | 85.5 | 89.0 | 100.0 | 7.6 | Strong |
| runner / middle stripe | 94.1 | 83.4 | 82.8 | 84.2 | 80.4 | 94.8 | 91.3 | 17.2 | Strong |
| runner / front stripe | 84.0 | 84.7 | 88.8 | 79.6 | 81.3 | 88.5 | 100.0 | 5.7 | Strong |
| runner / sole | 30.2 | 59.4 | 65.5 | 38.6 | 59.9 | 64.5 | 47.9 | 0.0 | Low |
| runner / toe panel | 10.9 | 74.4 | 74.6 | 34.7 | 82.4 | 82.8 | 66.9 | 20.5 | Moderate |
| sneaker / top toe cap | 73.4 | 71.3 | 79.8 | 64.6 | 64.9 | 76.6 | 83.5 | 1.7 | Strong |
| sneaker / ankle lining | 70.1 | 77.5 | 85.5 | 75.6 | 81.3 | 88.4 | 83.8 | 1.4 | Strong |
| sneaker / upper sole | 5.1 | 5.1 | 5.7 | 11.7 | 13.6 | 5.2 | 39.9 | 92.1 | Moderate |
| sneaker / round badge | 10.0 | 10.0 | 11.9 | 10.5 | 12.5 | 10.6 | 0.0 | 0.0 | Low |
| sneaker / lower sole | 70.9 | 74.3 | 79.2 | 38.3 | 74.4 | 73.1 | 60.1 | 4.6 | Moderate |
| car / front tyre | 26.3 | 26.3 | 29.5 | 14.3 | 45.8 | 29.8 | 21.5 | 44.7 | Low |
| car / spare tyre | 36.6 | 57.2 | 59.7 | 58.6 | 44.3 | 49.4 | 67.5 | 23.9 | Strong |
| car / headlamp | 46.7 | 46.6 | 52.7 | 29.0 | 80.9 | 83.1 | 75.3 | 4.0 | Strong |
| car / radiator | 86.5 | 85.6 | 87.4 | 76.4 | 78.1 | 87.1 | 96.9 | 6.5 | Strong |
| car / windscreen | 20.9 | 20.9 | 8.2 | 6.3 | 72.4 | 77.4 | 11.4 | 0.0 | Low |
| auto / plate | 40.0 | 40.0 | 45.5 | 12.2 | 12.1 | 14.6 | 30.0 | 0.0 | Moderate |
| auto / rear glass | 8.9 | 18.5 | 9.9 | 20.2 | 22.5 | 19.1 | 18.9 | 0.0 | Low |
| auto / spare cover | 67.5 | 43.2 | 45.5 | 71.3 | 58.7 | 36.0 | 55.0 | 49.0 | Moderate |
| auto / front lamp | 5.5 | 5.5 | 0.7 | 26.6 | 26.6 | 42.4 | 0.0 | 0.0 | Low |
| auto / front hub | 76.5 | 76.5 | 78.3 | 77.8 | 77.5 | 81.1 | 81.7 | 3.4 | Moderate |
| chair / front left leg | 9.9 | 82.0 | 88.7 | 53.2 | 24.4 | 89.4 | 93.5 | 2.7 | Moderate |
| chair / front right leg | 6.3 | 39.1 | 83.8 | 52.3 | 66.4 | 63.7 | 92.7 | 7.6 | Low |
| chair / seat top | 16.2 | 16.2 | 16.2 | 37.0 | 36.9 | 26.2 | 5.1 | 83.1 | Low |
| chair / top rail | 14.4 | 69.1 | 74.5 | 46.2 | 43.8 | 25.4 | 53.6 | 1.2 | Moderate |
| chair / front apron | 6.2 | 32.2 | 67.2 | 43.2 | 54.4 | 34.2 | 78.2 | 25.6 | Low |
| seat / left leg | 46.5 | 22.3 | 61.7 | 23.4 | 46.0 | 47.0 | 79.8 | 6.3 | Low |
| seat / right leg | 11.6 | 21.5 | 41.1 | 51.6 | 23.9 | 24.3 | 57.3 | 48.0 | Moderate |
| seat / seat fascia | 27.3 | 61.7 | 63.9 | 27.5 | 62.2 | 63.1 | 70.3 | 35.8 | Moderate |
| seat / back rail | 3.4 | 18.4 | 39.4 | 17.3 | 38.5 | 35.3 | 57.4 | 57.8 | Low |
| seat / lower crossbar | 6.4 | 21.0 | 23.4 | 20.7 | 36.6 | 40.4 | 49.6 | 52.9 | Low |
| computer / display | 84.3 | 96.8 | 89.8 | 90.4 | 78.5 | 97.9 | 70.1 | 9.7 | Strong |
| computer / trackpad | 9.6 | 87.3 | 7.7 | 44.3 | 87.2 | 89.2 | 0.0 | 92.3 | Low |
| computer / key field | 45.0 | 37.4 | 1.7 | 32.4 | 45.1 | 3.3 | 0.0 | 0.0 | Low |
| computer / top bezel | 90.4 | 82.6 | 92.2 | 82.2 | 93.5 | 88.8 | 100.0 | 6.4 | Low |
| computer / hinge | 9.3 | 66.7 | 63.1 | 39.9 | 72.0 | 27.5 | 57.7 | 35.8 | Moderate |
| audio / headband | 74.5 | 75.6 | 77.6 | 55.4 | 55.8 | 76.7 | 33.9 | 9.1 | Moderate |
| audio / left sleeve | 37.3 | 37.3 | 34.2 | 82.3 | 81.8 | 67.5 | 28.4 | 1.9 | Strong |
| audio / right sleeve | 21.2 | 21.2 | 41.8 | 66.3 | 66.8 | 68.9 | 61.2 | 14.4 | Strong |
| audio / left cushion | 28.1 | 27.4 | 27.4 | 69.5 | 72.6 | 73.8 | 26.7 | 72.3 | Low |
| audio / right cushion | 42.3 | 27.3 | 26.7 | 54.0 | 49.3 | 48.9 | 20.5 | 73.2 | Low |
| watch / LCD | 81.9 | 8.8 | 11.5 | 87.1 | 79.4 | 78.6 | 0.0 | 0.0 | Low |
| watch / dark face | 60.9 | 60.9 | 30.3 | 66.8 | 70.9 | 72.7 | 30.3 | 2.3 | Low |
| watch / clasp | 54.8 | 73.1 | 78.5 | 44.0 | 58.7 | 78.7 | 80.8 | 13.0 | Strong |
| watch / right case | 1.2 | 50.8 | 54.8 | 32.7 | 51.9 | 77.5 | 69.1 | 5.7 | Strong |
| watch / strap | 13.0 | 9.7 | 11.6 | 42.8 | 29.9 | 37.6 | 0.0 | 0.0 | Strong |
| bag / shoulder strap | 50.4 | 90.3 | 91.2 | 73.3 | 67.2 | 68.2 | 94.6 | 5.4 | Moderate |
| bag / badge | 14.9 | 14.9 | 19.1 | 28.1 | 28.1 | 57.9 | 19.3 | 8.4 | Moderate |
| bag / left inset | 34.4 | 67.9 | 68.3 | 85.6 | 81.4 | 81.4 | 37.7 | 27.7 | Low |
| bag / right inset | 33.9 | 18.8 | 46.0 | 74.4 | 56.1 | 39.9 | 43.4 | 1.2 | Low |
| bag / bottom tie | 2.0 | 52.2 | 54.4 | 47.3 | 52.9 | 54.8 | 86.7 | 41.3 | Moderate |
