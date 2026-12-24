# Owner preview on Workers Free

Keep the existing sketchforge-ai test Worker separate. Use a trusted checkout of this branch with Node 24 and Wrangler 4. From the repo root run:

    node --test tests/cloud.test.mjs
    npx wrangler@4 login
    npx wrangler@4 deploy
    npx wrangler@4 secret put PREVIEW_KEY

Use a random 32-character or longer ASCII password from a password manager at the secret prompt. Never commit or share it. Stop if prompted for a paid upgrade. Static files are public. AI requests fail closed without this secret, unless public mode is on. Only use the exact sketchforge-studio-preview.<your-subdomain>.workers.dev site you deployed. Keep the key private. Remove the secret to disable AI.

Open /studio.html, import a sketch, choose Generate → Cloudflare AI · private preview, describe the product and send. Review and accept. Press B, brush the sole, then choose Generate and explicitly ask for an orange sole with the same geometry. Compare against the original before accepting. Check the heel and tread for seams.

Each submission sends the entire canvas and prompt to Cloudflare. Use non-sensitive inputs. The mask stays in the browser and restricts the final composite. The model can shift outlines. Results with a changed aspect ratio are rejected. Stopping cancels browser work but may still consume free quota. No automatic retries.

## Usage limits and abuse protection

A SQLite-backed Durable Object (included in Workers Free) counts every render exactly, across all Cloudflare locations. Only valid uploads count. Defaults, set as variables in wrangler.jsonc:

| Variable | Default | Applies to |
|---|---|---|
| `LIMIT_PER_MINUTE` | 2 | each visitor |
| `LIMIT_PER_DAY` | 8 | each visitor (UTC day) |
| `LIMIT_GLOBAL_DAY` | 60 | all visitors and the owner combined |
| `LIMIT_OWNER_DAY` | 60 | preview key, within the shared cap |

Each visitor also gets one render at a time. Over a limit the Worker answers 429 with `Retry-After`, and Studio shows the message. Visitors are told apart by a SHA-256 hash of their IP address, the UTC date and a salt (`LIMIT_SALT` if set, otherwise the preview key). Raw addresses are never stored, and the counts expire after a day. Requests must come from the preview's own origin (`Origin`, and `Sec-Fetch-Site` where the browser sends it), with a 1200 × 800 PNG under 5 MB and a prompt of up to 1000 characters.

`PUBLIC_AI` is `off`: only the key can render. Set it to `on` to let anyone render within the visitor and global limits. Every mode refuses to run without the limiter. Check the free Workers AI allowance before raising `LIMIT_GLOBAL_DAY`. The cap counts reservations, including failed inference and dry runs. It cannot measure other Workers on the same account. Keep Workers Free and check the Cloudflare dashboard for actual usage.

The owner can test the public limits without spending quota by sending the key with `X-Limit-Test: public` and `X-Dry-Run: 1`. Such a request counts as a separate test visitor and skips the model.

Before opening it publicly, consider adding Turnstile (free, set up in the dashboard) to stop scripted use. Never distribute the owner key.
