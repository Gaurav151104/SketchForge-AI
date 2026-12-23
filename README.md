# SketchForge AI

Sketch a product, try a finish and change one detail without redrawing the rest. The first version works entirely in the browser. It includes a responsive showcase, a drawing studio, a small trained surface model, and tests for the editing engine.

## Try it locally

Use Node.js 20 or newer in the project directory. The browser app needs no package installation or API keys.

```sh
npm start
```

Open [the studio homepage](http://127.0.0.1:4173/) in a modern browser. Serving the directory over HTTP lets the browser load ES modules and the rendering worker.

- **Make a concept.** Choose Start sketching and Try a lamp outline. Select a color and Satin, Metal, or Fabric, then use Render sketch. Drag the Compare slider to see the difference.
- **Edit a detail.** Open Aero Runner from the gallery. Click the orange heel and use Tint with Cobalt, then Apply finish. The blue overlay marks your selection. Use the tolerance slider and click again to adjust it. Brush select adds to an existing selection.
- **Use your own work.** Sketch closed shapes, or import a PNG, JPEG, or WebP up to 15 MB. The image is fitted onto a white 1200 × 800 canvas. Simple shapes with dark, continuous edges work best.
- **Keep a copy.** Recent stores up to five designs in IndexedDB in the current browser. Undo and redo cover up to 12 changes during a session. Export PNG saves the current canvas without UI or selection overlays. Clearing site data removes the drafts.

Keyboard shortcuts include P for pencil, O for ellipse, R for rounded rectangle, E for eraser, B for brush selection, W for color selection, and Escape to close comparison or clear a selection. Use Ctrl/Cmd+Z to undo and add Shift to redo.

## What the model does

The local model predicts the orientation of a curved surface inside an outline. It cannot infer the product category or generate photorealistic details. The sneaker, headphone, and chair images are pre-made AI illustrations. The five-stage presentation is illustrative. It does not create a 3D mesh.

1. The engine floods light pixels from the canvas edges, leaving bounded regions available for shading. An explicit selection overrides this step.
2. Four line sweeps measure the relative distance to opposite boundaries. A small multilayer perceptron maps those four features to three components of a surface normal.
3. A worker shades the estimated surface with a procedural finish. Tint remaps existing brightness and skips neural inference.
4. The compositor copies the original pixels first and changes only the nonzero mask region. A regression test checks every channel outside that mask.

The estimator learns from numerical samples on synthetic ellipsoids. Complex concave contours, connected shadows and fine texture can produce artifacts. Color selection follows connected pixels and tone changes, so physically touching details of the same hue may be grouped together. The brush offers direct control.

## Source and verification

The editable static application lives in `dist/`. The project has no bundler or framework runtime.

| File | Responsibility |
| --- | --- |
| `dist/index.html`, `dist/home.mjs` | Interactive comparisons, gallery and process playback |
| `dist/studio.html`, `dist/studio.mjs` | Canvas tools, masks, history, comparison and export |
| `dist/engine.mjs`, `dist/render-worker.mjs` | Region detection, model inference and shading |
| `dist/drafts.mjs` | Local drafts |
| `dist/normals.mjs` | Trained weights used at runtime |
| `training/train.py` | Reproducible training and holdout evaluation |
| `tests/engine.test.mjs` | Automated tests for the editing engine |

```sh
npm test
```

To retrain optionally, use a Python 3.12 virtual environment from the project root. This replaces the bundled weights.

```sh
python -m pip install -r training/requirements.txt
python training/train.py
npm test
```

The bundled model was fitted to 50,000 samples. On 5,000 separate synthetic samples the measured median normal error was 2.09° and the 90th percentile was 4.49°. These measurements do not establish accuracy on hand-drawn products.

The three design studies were created for this project. Local font subsets include their OFL notices in `dist/fonts/`.

## Next steps

See [the product plan](PLAN.md) for the next milestones and acceptance tests.
