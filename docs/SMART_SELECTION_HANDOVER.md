# Continuing Magic Select V2

Work on `feature/magic-select-v2`, based on PR #22 head `c607dd0`. Keep the draft pointed at `feature/smart-component-selection`. Do not merge or deploy. Changes belong in smart-selection modules, tests, fixtures and SMART_SELECTION documentation only.

## Completed

- Held-out geometry and rendering fixed at `e895242`. Selector frozen at `3597a9a`. No tuning after the held-out run.
- Worker and cooperative fallback, candidate switching, overlays, mask preview, manual correction and local sheet export implemented. V1 remains the default client and local-file selection. Gallery demo starts on V2.
- [Method, evidence and reproduction](SMART_SELECTION_V2.md) and [all 62 comparisons](SMART_SELECTION_RESULTS.md). Gallery IoU improved to 65.8%. Held-out IoU declined to 14.1% from V1's 15.0%. Avoid production claims.
- 110 project tests and 21 selection tests passed in Node, including worker transfer, preview pixels and cancellation. Existing companion modules and tests were read at the base SHA for a partial checkout. GitHub commits use the full parent tree.

## Outstanding verification

1. Run the following on a machine with Chromium and Playwright available. The evaluation workspace lacked its Chromium binary and remote Chrome could not reach the local server. Browser pass status is unknown. There was no hosted test.
   - Serve with `python -m http.server 8080 --bind 127.0.0.1 --directory dist`.
   - From a second shell run `node tests/smart-selection-lab/browser.cjs`. Check rapid clicks, thumbs, V2 offset, versions, brush and history, local file defaults, and both PNGs. Inspect the layout at 320, 768 and 1366 px. The script simulates unavailable Worker at 768 px.
   - Manually verify the slider, alpha gaps, cancelled strokes, keyboard access, binary PNG pixel values and sheet labels. Profile rendering, memory and input latency on a low-end phone.
2. Obtain permission-cleared annotated product photos. Split by original product before development, retain a fresh sequestered test set and keep all pixels local. The published test set must remain a regression record. Do not fit to its scores or labels.
3. Use new development examples to test stricter edge competition, negative-prompt propagation and bounded flood work. Record both underselection and spill. Rerun the controls, report the new test independently and keep V1 until there is evidence of a gain.
4. Neural models and WebGPU remain unevaluated. Obtain explicit approval before any large download. Do not commit weights or loosen policy.
