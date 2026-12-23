# Generation preview

Start the studio with `npm start` at http://127.0.0.1:4173. Open Aero Runner and select the heel, or try the lamp outline without selecting a part. Choose Generate.

Offline demo uses local tint or shading. The demo does not interpret text. It works without a backend. The local backend option is disabled for file URLs. The original stays visible for comparison. Accept adds two checkpoints and one undo step. Discard leaves the document untouched.

## Local API

The browser sends requests only on explicit submission in local backend mode. It expects the development origin above to be allowed. The API base is http://127.0.0.1:8787/api.

- GET /status must return provider.name (mock or comfyui), provider.ok and provider.capabilities.local. Only healthy local providers receive images.
- POST /assets accepts multipart file and kind (sketch or mask), returning id. Both files are 1200 × 800 PNGs. White RGB selects edits and black protects the rest.
- POST /jobs accepts type, prompt, inputAssetId, optional maskAssetId and optional clientRef. Projects remain in IndexedDB.
- GET /jobs/:id/events streams progress. If the stream stalls or closes, the client polls GET /jobs/:id. Expected states include queued, running, succeeded with resultAssetId, failed and canceled. Progress ranges from 0 to 1.
- GET /assets/:id supplies the finished image. The server returns a hard-edged edit. The browser applies inward feathering once and checks the dimensions and visible change.
- POST /jobs/:id/accept, /discard or /cancel records a decision. Submission is manual. Resubmitting creates a fresh job.

This is a client contract pending verification with the Express implementation. Keep the dialog open while waiting. Page reload does not recover a job. Do not enable real inference until the configured provider and workflow are tested.
