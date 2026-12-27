# Design presentation board

Open **Exchange → Open Presentation Board** in Studio. For local development run
`npm start` and open [the board](http://127.0.0.1:4173/presentation.html).
Export each design stage from Studio and select the files manually, or choose **Load example**.
The example uses the existing Aero Runner sketch, a greyscale study of the gallery image
and its original colour version. No model runs.

## Prepare a board

1. Choose Comparison for a horizontal sequence, Editorial for a process story or Showcase for a final-product lead.
2. Drop one file on each stage or focus its button and press Enter or Space. Repeat to replace an image. An invalid file leaves the previous image in place.
3. Enter the project, designer, category, notes and finishes. Keep copy short. Long lines are compressed to fit. Use arrow keys within the layout group.
4. Choose Landscape (1920 × 1080), Social (1080 × 1350), 4K (3840 × 2160) or A4 (2480 × 3508). Export PNG saves only the canvas. For print choose A4, then Print, A4 portrait, fit to page and turn off browser headers and footers. Printer margins vary. The PNG has enough pixels for approximately 300 ppi at A4, without a custom DPI tag.
5. Reset clears the session after confirmation. Download before closing or reloading.

## Local processing

The UI owns file handling, bitmap lifetime and export. The engine handles header checks, colour sampling math, layout and drawing. PNG, common baseline/progressive JPEG and WebP files are checked before decoding and dimensions are checked again after decoding. Limits are 15 MiB per image, 8192 px per side and 24 MP. Processing is serial. Large images can still strain mobile memory. Use smaller sources if needed.

The palette ranks 4-bit-per-channel bins on a sample up to 192 px across, skipping pixels below half opacity. It prefers separated colours and then fills from remaining bins. A flat or transparent image can yield fewer than five swatches. The page has no persistence, remote image imports, telemetry or server calls. The browser loads the page, modules, fonts, mark and optional example assets locally from the same origin.

## Verification

Run `npm test` for the engine tests. With Chrome and playwright-core available, run
`node scripts/check-studio.cjs` to check the Studio link, demo, palette and PNG download.
For manual review, try replacing the final image, check that both palettes update and
check print preview for absence of controls.
