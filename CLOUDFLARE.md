# Owner preview on Workers Free

Keep the existing sketchforge-ai test Worker separate. Use a trusted checkout of this branch with Node 24 and Wrangler 4. From the repo root run:

    node --test tests/cloud.test.mjs
    npx wrangler@4 login
    npx wrangler@4 deploy
    npx wrangler@4 secret put PREVIEW_KEY

Use a random 32-character or longer ASCII password from a password manager at the secret prompt. Never commit or share it. Stop if prompted for a paid upgrade. Static files are public. AI requests fail closed without this secret. Only use the exact sketchforge-studio-preview.<your-subdomain>.workers.dev site you deployed. Keep the key private. Remove the secret to disable AI.

Open /studio.html, import a sketch, choose Generate → Cloudflare AI · private preview, describe the product and send. Review and accept. Press B, brush the sole, then choose Generate and explicitly ask for an orange sole with the same geometry. Compare against the original before accepting. Check the heel and tread for seams.

Each submission sends the entire canvas and prompt to Cloudflare. Use non-sensitive inputs. The mask stays in the browser and restricts the final composite. The model can shift outlines. Results with a changed aspect ratio are rejected. Stopping cancels browser work but may still consume free quota. No automatic retries.

This is an owner test. Before inviting users add abuse controls and per-user limits, review headers and verify live alignment, latency and account usage. Never distribute the owner key.
