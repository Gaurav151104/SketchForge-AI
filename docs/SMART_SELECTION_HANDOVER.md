# Magic Select V2 follow-up

See [the current evaluation](SMART_SELECTION_ACCURACY.md) and [62 regression cases](SMART_SELECTION_RESULTS.md). Keep the draft stacked on feature/smart-component-selection. Preserve V1 as the API and file default.

- Run `node tests/smart-selection-regression.mjs` with the optional local photo directory before changing the selector. The original procedural split and the published photos are now regression data. Reserve new products and annotators for the next blind test.
- Collect permission-cleared photos of diverse products, especially thin rails, hardware, patterned patches and specular surfaces. Track per-product IoU as well as per-click averages. Compare clicks at several distances from the boundary.
- Test the ordinary HTTP module path with the existing browser.cjs harness and physical touch devices. Chrome offline checks used an embedded worker. Verify hosting MIME and CSP without changing policies.
- Keep any future neural backend explicitly optional. Obtain approval for weight downloads and validate licensing first.
