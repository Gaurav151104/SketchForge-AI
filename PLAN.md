# SketchForge AI product plan

**Goal** — Help a product designer test a small change to a sketch while preserving the rest of the design.

## First version · delivered

The studio offers drawing, imported line art, on-device material previews, selection by brush or connected color, comparison, local drafts and PNG export. The showcase presents three prepared concepts with a draggable sketch-to-render split.

A useful demo is changing the heel of the Aero Runner while retaining the original laces, upper and sole. A second demo is drawing an ellipse and applying a metal finish. The latter exercises the actual learned model.

## Next milestone · generate a product from a sketch

Start with footwear and a small set of original sketches. Keep the local renderer available as a fast preview.

1. Evaluate image editing models with the same sketches, prompts and output sizes. Compare silhouette retention, quality, delay and cost per accepted result.
2. Put provider credentials on a server. Add authentication, input limits, a spending limit and an explicit Generate action that explains what will leave the browser.
3. Return one candidate at a time. Preserve the original sketch, make failed jobs recoverable and let the user accept or discard the candidate.
4. Run an evaluation on simple, complex and incomplete outlines. Record contour alignment, latency, cost and whether the designer recognized their intended form. Review the results before committing to a provider.

## Following milestone · change one part by prompt

Send the design, selection mask and requested edit to the chosen model. Composite the candidate into the original using the selection mask in canvas coordinates. Apply any edge feathering inside the selection.

Acceptance tests should cover a changed sole, a new upper material and a recolored heel. Check pixel equality outside the mask before PNG encoding, verify the masked region actually changed, and inspect edge seams by eye. Confirm cancellation, retry, undo and restore on desktop and touch devices.

## Later · compare variations

Add named branches of a design, version comparison and saved material recipes when repeated editing works well. Consider a 3D gallery only after testing the experience on lower-powered phones.
