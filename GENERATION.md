# Generation preview

Start the studio with `npm start` at http://127.0.0.1:4173. Open Aero Runner and select the heel, or try the lamp outline without selecting a part. Choose Generate.

Offline demo uses local tint or shading. The demo does not interpret text. It works without a backend. The local backend option is disabled for file URLs. The original stays visible for comparison. Accept adds two checkpoints and one undo step. Discard leaves the document untouched.

## Local API

The browser sends requests only on explicit submission in local backend mode. It expects the development origin above to be allowed. The API base is http://127.0.0.1:8787/api.

- GET /status must return provider.name (mock or comfyui), provider.ok and provider.capabilities.local. Only healthy local providers receive images.
- POST /assets accepts multipart file and kind (sketch or mask), returning id. Both files are 1200 × 800 PNGs. White RGB selects edits and black protects the rest.
- POST /jobs accepts type, prompt, inputAssetId, optional maskAssetId, optional clientRef and a requestId (a fresh UUID per submission). Resending the same request returns the job already created, so a lost reply never starts a second job. Projects remain in IndexedDB.
- GET /jobs/:id/events streams progress. If the stream stalls for 20 seconds or drops, the client polls GET /jobs/:id. Expected states include queued, running, succeeded with resultAssetId, failed and canceled. Progress ranges from 0 to 1.
- GET /assets/:id supplies the finished image. The server returns a hard-edged edit. The browser applies inward feathering once and checks the dimensions and visible change.
- POST /jobs/:id/accept, /discard or /cancel records a decision. Submission is manual. Resubmitting creates a fresh job.

### Server outages

Once /status has answered, the client treats network failures, timeouts and HTTP 408, 429, 500, 502, 503 and 504 as temporary. It retries uploads, job creation, job polling and the result download for up to 120 seconds of continuous failure, and shows "Reconnecting to local server… N s". The backend keeps or resumes the job across a restart, so the same job finishes. Cancel works at any point. A failing /status (backend not started) is still reported at once.

After 120 seconds the client stops and says so. If the server cannot take the cancel or discard for a job the dialog is leaving, the studio stores that decision in localStorage. It sends it again every 5 seconds, and when the studio next opens, until the server confirms it or reports the job gone. A job abandoned during an outage therefore does not run on unseen or keep an undecided result.

Each stored decision has its own key (`sketchforge.pendingJobDecision:<id>`), so several studio tabs can queue decisions at once without overwriting each other. Any open tab may send them. A tab removes a key only if it still holds the decision that tab sent, so a newer decision for the same job survives.

Cancel during job creation aborts the request in flight and stops the retries. So does giving up after 120 seconds. If a creation request went out and no reply came back, the server may have created the job. The client therefore stores a cancel for the requestId and sends it to POST /jobs/requests/:requestId/cancel. That cancels the job if it exists, and otherwise blocks a late POST with that requestId from creating one. If the server answered with an error, it created nothing and no cancellation is needed.

The Express implementation is verified by backend/scripts/e2e-studio.mjs and backend/scripts/recovery.mjs. Keep the dialog open while waiting. Page reload does not resume watching a job; it only sends stored cancel and discard decisions. Do not enable real inference until the configured provider and workflow are tested.
