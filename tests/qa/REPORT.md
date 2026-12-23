# SketchForge frontend QA

**Base** `feature/generation-preview` at `8406734b65dfad6d981a5c736ef155509d6c7159`
**Result** Three reproducible UI failures. No data loss or mask leakage observed in the cases below. Production code was left unchanged.

## Reproduce

From the repository root with Node 20+, Chrome and the existing browser suite's `playwright-core` available, run each command separately. Browser tests serve local files via Playwright routing in disposable profiles. The new tests reject unexpected HTTP origins. No backend or model is needed.

| Command | Observed result |
| --- | --- |
| `node --test` | 42 passed, 0 failed |
| `node scripts/check-studio.cjs` | Passed. Selection tools, undo/redo, versions, zoom, touch, import/export, all 960,000 pixels for a masked edit, project search, duplication, deletion, refresh, backup round trip, corrupt backup, quota recovery, migration and stale writes |
| `node tests/check-intelligence.cjs` | Passed. Worker analysis, comparison, gap repair, acceptance reset, clean 1200 × 800 PNG and reimport |
| `node tests/qa/workflows.cjs` | Passed. Blank canvas guard, preview/discard/accept, original comparison, history, material selection, PNG and design sheet, empty server prompt, masked demo, corrupt image rejection |
| `node tests/qa/layout.cjs` | Failed on the three checks below in two runs. Intentionally exits nonzero until fixed |

## Reproducible defects

1. **Medium · Keyboard shortcuts dialog lacks an accessible name.** Open Studio, activate the question mark button and inspect the dialog in Chrome's Accessibility pane. The visible Shortcuts heading does not name the dialog. Expect a named dialog when focus enters it. Escape closes it. Associate the heading with `#shortcuts` via `aria-labelledby`.
2. **Medium · Design versions dialog lacks an accessible name.** Open Studio, try the lamp and choose Versions. Inspect the dialog's computed name. It is empty despite the Design versions heading. Expect that heading to identify the dialog to assistive technology. Link it to `#timeline`.
3. **Low · Homepage horizontal overflow in landscape.** Open the homepage at 320 × 568, resize to 390 × 844 then 844 × 390. Compare `document.documentElement.scrollWidth` with `innerWidth`. Observed 849 versus 844 CSS pixels. Expect content to fit the viewport. Check breakpoint sizing near 844 px before changing layout.

## Measurements and coverage limits

Headless Chrome 159.0.8154.110 on Windows, GPU disabled. Layout checks covered Home, Studio, Projects, Generate, Material Lab and Sketch Inspector at 320 × 568, 390 × 844, 844 × 390, 768 × 1024 and 1366 × 768. Checks include document and dialog width, visible control label heuristics, two dialog role/name assertions, touch activation and Escape. These checks cannot certify WCAG compliance, visual quality, assistive technology behavior or physical device compatibility.

One workflow run measured 366 ms from lamp demo click to preview, 297 ms to enable Material Lab Apply, 326 ms for inspector navigation to readiness and 1,473 ms for the 2000 × 1414 sheet download. The longest observed main-thread task during sheet export was 149 ms. Profile this operation on slower devices. These timings include automation overhead and are observations, not performance budgets.

Aero Runner heel selection changed 31,210 pixels and changed zero outside the visible mask across 960,000 pixels. This covers one selection with default feathering. Generation used the offline demo. Live API, inference, network latency, Safari, Firefox and physical phones remain unverified.
