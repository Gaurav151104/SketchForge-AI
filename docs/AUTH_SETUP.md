# Authentication setup (Supabase Auth)

Accounts in SketchForge are optional. Without configuration the Studio behaves exactly as before, in guest
mode: there is no Sign in button, the SDK is never downloaded and the Content Security Policy does not change.
This guide explains how to turn accounts on with a free Supabase project. It also covers how Google sign-in and
email links work, and what this foundation does and does not protect.

## How it fits together

```
Browser                                   Cloudflare Worker (worker.mjs)         Supabase (free project)
auth.html, studio.html                    GET /api/auth/config                   https://<ref>.supabase.co
  auth-page.mjs, account-menu.mjs  ---->    {url, publishableKey}                  Auth API only
  auth-service.mjs  (state, actions)        or {enabled:false, reason}
  auth-rules.mjs    (pure rules) <-------- shared by the browser, the Worker and scripts/start.mjs
  vendor/supabase-js-2.121.0.js (pinned by SRI) ------------------------------->  sign in, OAuth, reset
                                          CSP connect-src gains exactly <url>
```

| File | Responsibility |
| --- | --- |
| `dist/auth-rules.mjs` | Pure functions with no DOM. Validates configuration and refuses secret and service-role keys. Also handles password strength, email checks, error messages, safe return pages and reading callback errors. |
| `dist/auth-service.mjs` | Loads the configuration, then loads the SDK only if that configuration is valid. Owns the session state (`disabled`, `loading`, `signed-out`, `signed-in`, `recovery`, `error`) and the actions. Contains no UI code. |
| `dist/auth.html`, `auth.css`, `auth-page.mjs` | The page for signing in, creating an account, Google, forgot password, setting a new password and verifying email. |
| `dist/account-menu.mjs`, `account.css` | Studio's Sign in link and avatar menu. They run as a separate module after Studio loads, so an auth failure cannot affect drawing. |
| `worker.mjs` | Serves `GET /api/auth/config` and the conditional CSP. `scripts/start.mjs` serves the same endpoint locally. |

The SDK is the official `@supabase/supabase-js` 2.121.0 browser bundle (MIT), vendored unmodified. This keeps
`script-src 'self'` without adding a CDN.

## 1. Create the Supabase project (free)

1. Sign in at <https://supabase.com> and create a project on the **Free** plan. No payment method is required.
   Store the database password in your password manager; SketchForge never uses it.
2. Copy the **Project URL**, `https://<project-ref>.supabase.co`.
3. In the project's **API keys** settings, copy the **publishable key** (`sb_publishable_…`). The legacy **anon**
   JWT is also accepted.
   - Never use the **secret** key (`sb_secret_…`) or the legacy **service_role** key. The Worker and the local
     server refuse both, so accounts stay off. A secret pasted into `wrangler.jsonc` would still reach Git, so
     rotate it in Supabase immediately if that ever happens.

Free projects are paused after a period of inactivity. Restore a paused project from the dashboard. While it is
paused, the page reports that the sign-in service cannot be reached.

## 2. Authentication settings

Supabase renames its dashboard menus from time to time. The settings below live under **Authentication**.

**Email provider**
- Enable it and keep **Confirm email** on.
- Set the minimum password length to at least **8**. The page requires 8 characters and a "Fair" strength score
  before it creates an account. Supabase's own setting is the one actually enforced.
- Turn on leaked-password protection if your plan offers it.

**URL configuration**
- **Site URL**: `https://sketchforge-studio-preview.<your-subdomain>.workers.dev/auth`
- **Redirect URLs**, as exact entries with no wildcards:
  - `https://sketchforge-studio-preview.<your-subdomain>.workers.dev/auth`
  - `https://sketchforge-studio-preview.<your-subdomain>.workers.dev/auth.html`
  - `http://127.0.0.1:4173/auth.html` (local development)
  - `http://localhost:4173/auth.html` (only if you browse via `localhost`)

The page always sends its own address without a query string (`location.origin + location.pathname`), so exact
entries are enough. Cloudflare serves `auth.html` at `/auth`, so list both forms. The return page after sign-in
is kept in `sessionStorage` (`sketchforge-auth-next`) and limited to Studio pages. Redirect URLs therefore
never need query strings.

**Email sending**
- Supabase's built-in sender is meant for testing. It has a very low hourly limit and, at the time of writing,
  delivers only to members of your Supabase organization. Configure custom SMTP before opening sign-ups to the
  public. Several providers have free tiers, so this decision can wait at no cost.
- The default email templates work with this app as they are.

## 3. Email verification and password reset

The client uses the **PKCE** flow. When someone signs up or asks for a reset, the SDK stores a one-time code
verifier in that browser. The link from the email must therefore be opened **in the same browser**.

- **Create account** shows "Check your email" with a resend button (30-second cooldown). Opening the link signs
  the user in and returns them to Studio.
- **Sign in before confirming** offers to resend the confirmation email.
- **Forgot password** shows the same message whether or not the address has an account. The link opens "Set a
  new password" (Supabase's `PASSWORD_RECOVERY` event), and the new password must pass the same strength check.
- **A link opened in another browser** cannot be completed there. The page says so and asks the user to sign in
  with their password, which works because the email address is already confirmed.
- **An expired or used link** is reported as expired. It does not end a session that is already active.

In every case the code or error is removed from the address bar.

The page also handles sign-up for an address that is already registered. With confirmation on, Supabase answers
exactly as it would for a new address, so the page shows the same "Check your email" screen and reveals nothing.

## 4. Google sign-in

1. In Google Cloud Console (free), create or select a project.
2. Configure the OAuth consent screen (Google Auth Platform):
   - User type: External.
   - App name: SketchForge, with a support email.
   - Scopes: only the default `openid`, `email` and `profile`.

   While the app is in **Testing**, only the listed test users can sign in. Publish the app to open it to
   everyone.
3. Create an **OAuth client ID** of type **Web application**:
   - **Authorized redirect URI**: `https://<project-ref>.supabase.co/auth/v1/callback`. Copy the exact value
     that Supabase shows on its Google provider page.
   - **Authorized JavaScript origins**: the preview origin and `http://127.0.0.1:4173`.
4. In Supabase, open **Authentication → Sign-in providers → Google**, enable it, and paste the client ID and
   client secret. The Google client secret lives only in Supabase: never in this repository, the Worker or the
   browser.

The flow runs: **Continue with Google** → Google → Supabase callback → `/auth` with a one-time code → the SDK
exchanges the code → Studio.

## 5. Local development

```powershell
$env:SUPABASE_URL = 'https://<project-ref>.supabase.co'
$env:SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_...'
npm start            # http://127.0.0.1:4173
```

Without these variables, the local server answers `{"enabled":false,"reason":"missing"}` and the Studio stays
in guest mode. A local Supabase CLI stack (`http://127.0.0.1:54321`) is also accepted. The local static server
sends no CSP, so check CSP behaviour against the Worker (see below).

## 6. Cloudflare configuration

Both values are public by design. Set them as plain `vars` in `wrangler.jsonc` through a reviewed pull request:

```jsonc
"SUPABASE_URL": "https://<project-ref>.supabase.co",
"SUPABASE_PUBLISHABLE_KEY": "sb_publishable_...",
```

Then deploy as usual with `npx wrangler@4 deploy`. Do not store these values with `wrangler secret put`; they
are not secrets. Never put a secret key in them.

When both values are valid, the Worker:
- serves them at `GET /api/auth/config` with `Cache-Control: no-store`;
- adds **exactly** that origin to `connect-src`.

Nothing else in the CSP changes. Inline scripts stay blocked, and Turnstile keeps its `script-src` and
`frame-src` entries. `form-action 'none'` and `frame-ancestors 'none'` stay. Turnstile, the per-visitor limits,
the shared daily cap and the owner key are untouched.

If either value is missing, malformed or a secret, the endpoint returns
`{"enabled":false,"reason":"missing"|"misconfigured"}`. The CSP stays unchanged, the Studio stays in guest mode,
and the key is never echoed back.

Check after deploying:

```powershell
$site = 'https://sketchforge-studio-preview.<your-subdomain>.workers.dev'
Invoke-RestMethod "$site/api/auth/config"
(Invoke-WebRequest -UseBasicParsing "$site/auth").Headers['Content-Security-Policy']
```

**Vercel**: the static Vercel deployment has no `/api` routes, so accounts stay off there and its CSP is
unchanged. `scripts/check-demo.mjs` asserts this.

## 7. Security considerations

- **Signing in grants no server access.** The Worker never reads a Supabase session. AI limits, Turnstile and
  the owner key behave exactly as before for everyone. A future server feature that depends on an account must
  verify the access token on the server: its signature against the project's JWKS, its expiry and its audience.
  It must not trust `user_metadata`, which users can edit.
- **Row Level Security comes before any data.** The publishable key is public. Enable RLS on every table before
  it holds anything, with policies scoped to `auth.uid()`. No tables exist yet.
- **Passwords** go only to Supabase, over HTTPS. They are never stored, logged or put in URLs:
  - inputs have no `name`;
  - forms use `method="post"`, so nothing reaches the address bar even if JavaScript fails;
  - the password field is cleared after every attempt.

  Supabase stores only hashes.
- **Session tokens** are kept in `localStorage` under `sketchforge-auth`, which is standard for supabase-js on a
  static site. Any cross-site scripting could read them, which is why the CSP stays strict: same-origin scripts
  plus Turnstile only, no inline scripts, no `unsafe-eval`. Keep it that way.
- **The SDK cannot change silently.** It is vendored and pinned by Subresource Integrity in `auth-service.mjs`,
  and `tests/auth.test.mjs` checks the hash. `.gitattributes` keeps its bytes exact on Windows checkouts.
- **Open redirects are blocked.** The page returns only to Studio pages.
- **Sign-out** uses scope `local`. If Supabase cannot be reached, this device's session is still deleted. The
  user is then told that the server session will expire on its own; its refresh token stays valid until then.
- **Expired sessions**, from a refresh failure or a sign-out in another tab, return Studio to the signed-out
  state with a message. Work in progress is untouched.
- **Nothing is uploaded.** Signing in never uploads or links local projects. This branch has no sync.
- **Abuse protection.** Supabase applies its own Auth rate limits. Supabase can also check Turnstile tokens on
  sign-up, sign-in and reset; that is listed as remaining work.

## 8. Updating the vendored SDK

1. In a scratch folder on D:, run `npm pack @supabase/supabase-js@<version>`.
2. Confirm that the tarball matches `npm view @supabase/supabase-js@<version> dist.integrity`.
3. Copy `package/dist/umd/supabase.js` unchanged to `dist/vendor/supabase-js-<version>.js`, and copy the package
   licence to `dist/vendor/supabase-js-LICENSE.txt`.
4. Compute the new hash:
   `node -e "const c=require('crypto'),f=require('fs');console.log('sha384-'+c.createHash('sha384').update(f.readFileSync(process.argv[1])).digest('base64'))" dist/vendor/supabase-js-<version>.js`
5. Update `SDK` and `sdkUrl` in `dist/auth-service.mjs` and the file name in `tests/auth.test.mjs`.
6. Read the changelog for changes to `signOut` and the auth events, then run `npm test` and the browser checks.

## 9. Status

**Completed (feature/authentication)**
- [x] Optional, configuration-driven accounts. With no configuration, Studio stays exactly as it was.
- [x] The Worker endpoint, a CSP that adds only the configured origin, and refusal of secret and service-role
      keys.
- [x] The sign-in page:
  - sign in, create account and Continue with Google;
  - forgot password and set a new password;
  - email verification with a resend cooldown;
  - a password visibility toggle and strength feedback;
  - loading, success and error states, and Continue as guest.
- [x] The Studio Sign in link, initials avatar and account menu with sign-out (keyboard and pointer).
- [x] Session restoration, expired-session handling, network-failure messages, honest offline sign-out, and
      removal of callback parameters from the address bar.
- [x] Regression tests in `tests/auth.test.mjs`. Chrome checks at 1366 px and 320 px for guest mode, missing
      configuration and an unreachable project.
- [x] Sign-up, confirmation, sign-in, Google, reset, expiry and sign-out in Chrome with the real SDK and the
      Worker's CSP, against a **local stand-in** for the Auth API. No real Supabase project, Google account or
      email has been used yet.

**Remaining**
- [ ] Owner: review the optional sign-in disclosure in the Privacy Policy and add a private contact method
      and process for requesting account deletion before enabling accounts. Never collect requests in public issues.
- [ ] Owner: create the Supabase project and set `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` (sections 1–2).
- [ ] Owner: create the Google OAuth client and enable the provider (section 4).
- [ ] Owner: configure custom SMTP before public sign-ups.
- [ ] Test against the real project at 1366 px and 320 px:
  - sign-up, confirmation, sign-in and wrong password;
  - Google;
  - reset, sign-out and expiry.
- [ ] Turnstile CAPTCHA for Supabase Auth (`captchaToken` on sign-up, sign-in and reset), using the free
      Turnstile widget.
- [ ] Email links that work across devices (token-hash links verified with `verifyOtp`).
- [ ] Optional "Sign out everywhere" (scope `global`) and account settings. Deleting an account needs a
      server-side function and is out of scope.
- [ ] Server-side JWT verification, only once a feature needs it.
- [ ] Cloud project sync is not started, by design. It needs RLS-protected tables and explicit consent, and it
      must never upload anything automatically.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| The page says accounts are not available | `/api/auth/config` returned `enabled:false`. With `missing`, the values are not set. With `misconfigured`, the URL is invalid or the key is a secret. |
| "Unable to reach the sign-in service" | The device is offline, the project is paused, or `SUPABASE_URL` is wrong. |
| Google shows `redirect_uri_mismatch` | The Google client's redirect URI must be the Supabase callback URL, not the SketchForge page. |
| You land on the Site URL instead of the page you started from | That page's exact URL is missing from **Redirect URLs**. |
| "This link could not sign you in on this browser" | The link was opened in a different browser from the one that requested it. Sign in with the password, or request a new reset link here. |
| No confirmation email arrives | The built-in sender's limits apply. Configure SMTP. |
