# Material Lab

Material Lab runs entirely on your device. The ten procedural finishes approximate surface appearance in 2D. Grain stays in canvas coordinates and does not follow 3D curves. These are visual studies and cannot certify a physical fabric or predict manufacturing results.

## Edit a component

1. Run `npm start` with Node 20 or later. Open the local studio, then choose Aero Runner.
2. Click the orange heel. Inspect the blue mask. The pull tab has a similar colour. Subtract it with the selection brush while holding Alt if you want it unchanged. You can save the selection with a component name.
3. Choose **Finish → Material Lab**. For a hand drawing you can also use a closed dark outline without a selection.
4. Pick a material and try **Detail**. A new material loads its suggested colour and surface settings. Use the colour picker or type a hex value. **+** keeps your seven most recent saved colours in this browser when storage is available.
5. Adjust texture strength, scale, grain direction, roughness, reflectivity and light angle. **Original** compares with the working canvas. Each preview uses the same starting pixels.
6. **Save preview PNG** exports the full 1200 × 800 result even in Detail view. **Design sheet** lets you enter a designer, project and component, and pick two alternative colours. The sheet is a 2000 × 1414 PNG that includes the current finish, component marker and surface settings. New gallery studies use the reference drawing. Imported designs use the fitted source. The demo uses the unedited sneaker.
7. **Apply to selection** commits one undoable change. Closing the dialog discards the preview. Use Versions to preserve a named checkpoint. Surface sliders are temporary and the saved result is rasterized.

## Portable demo

Run `node scripts/build-material-demo.mjs` to build a self-contained HTML file for the Aero Runner heel. The sample mask includes a manual correction for the pull loop. The file has no external dependencies and can be opened directly in a modern browser. It supports changing materials, comparing with the original and exporting both PNGs. Selection tools, custom images and undo remain in the full studio.

## Verification

Run `npm test` for the renderer, masks, history and editor tests. For a manual check, export the working canvas and black-and-white mask from Exchange before opening Material Lab. Compare the preview PNG against these files. Confirm that some selected pixels changed and zero protected pixels changed. Repeat after adjusting feathering, and check that undo returns to the original canvas and selection.
