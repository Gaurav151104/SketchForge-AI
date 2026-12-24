# Studio on Workers Free

The release config enables public AI and disables the temporary verification page. A plain deployment of this release opens visitor access on the configured Worker. Keep the separate sketchforge-ai test Worker unchanged.

## Deploy the existing Worker

Confirm Workers Free, the matching Turnstile widget and the existing Worker secrets before publishing. Do not replace the secrets during an update. From a clean checkout of main with Node 24 and Wrangler 4, run the following after signing in.

    npm test
    node scripts/check-demo.mjs
    npx wrangler@4 deploy

Check that /api/limits reports public access and a configured widget. Confirm /owner/turnstile-check is unavailable. Test generation and a masked edit in a browser without an owner key. If the deployment fails verification, return PUBLIC_AI to off and redeploy. Removing the owner key alone does not disable public AI.

For a fresh installation, first set PUBLIC_AI to off. Configure the correct hostname, a private LIMIT_SALT or PREVIEW_KEY, and the Turnstile settings below before enabling visitor access. Never commit secrets.

Open /studio.html, import a sketch, choose Generate → Cloudflare AI, describe the product and send. Review and accept. Press B, brush the sole, then choose Generate and explicitly ask for an orange sole with the same geometry. Compare against the original before accepting. Check the heel and tread for seams.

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

`PUBLIC_AI` is `on` for visitor access. Set it to `off` for owner-only access. Every mode refuses to run without the limiter. Check the free Workers AI allowance before raising `LIMIT_GLOBAL_DAY`. The cap counts reservations, including failed inference and dry runs. It cannot measure other Workers on the same account. Keep Workers Free and check the Cloudflare dashboard for actual usage.

The owner can test the public limits without spending quota by sending the key with `X-Limit-Test: public` and `X-Dry-Run: 1`. Such a request counts as a separate test visitor and skips the model.

## Bot protection (Turnstile)

Cloudflare Turnstile (free) checks that public renders come from a person. Most people see nothing, and some are asked for one click. The Worker verifies each single-use token with Cloudflare before a render counts: it must be valid and issued for this hostname with the action `render`. Failed checks never reach the model or the limits, and if Cloudflare cannot be reached, the render is refused. Public mode stays locked until both values are set:

- `TURNSTILE_SITE_KEY`, a public variable in wrangler.jsonc. Studio reads it from `/api/limits`.
- `TURNSTILE_SECRET`: `npx wrangler@4 secret put TURNSTILE_SECRET`.

Create the widget in the dashboard under Turnstile (managed mode, hostname of the preview), or with the API using the `challenge-widgets.write` scope. The preview key skips Turnstile. The owner can still test it: a public dry run (`X-Limit-Test: public`, `X-Dry-Run: 1`) that sends `X-Turnstile` is verified like a visitor's request. Never distribute the owner key.

**Temporary owner check.** `npx wrangler@4 deploy --var OWNER_CHECK:on` serves `/owner/turnstile-check`. That page shows the real widget and sends its token with the preview key as a public dry run, then sends the same token again to confirm it is refused. Nothing is rendered. A plain `npx wrangler@4 deploy` removes the page.
