# Magic Select V3 continuation

See [current results and reproduction](SMART_SELECTION_V3.md). Continue on feature/magic-select-v2 and keep PR #24 in draft. The 50 product cases and 20 older photos are now public regression sets.

1. Profile V3 at Studio size, especially repeated V2 analysis, graph traversal and boundary fitting. Avoid caching full masks per click. Preserve worker cancellation and the older API defaults.
2. Investigate the trackpad and watch regressions, narrow rails and fragmented fabric. Check whether prompts can be applied locally without disturbing correct distant areas. Never rank production masks using reference scores.
3. Collect a new product-disjoint, higher-resolution set with independently reviewed labels. Include actual human corrections and test the reliability of confidence buckets. Freeze before evaluation.
4. Run tests/smart-selection-lab/browser.cjs on a machine with loopback HTTP and Playwright. Verify real mobile devices and ordinary CSP. No policy changes or model downloads.

[Earlier V2 accuracy](SMART_SELECTION_ACCURACY.md) · [V2 regression tables](SMART_SELECTION_RESULTS.md)
