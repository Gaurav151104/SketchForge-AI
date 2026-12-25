import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import worker from '../worker.mjs';
import { authMessage, callbackError, checkConfig, initials, passwordStrength, safeNext, validEmail } from '../dist/auth-rules.mjs';
import { createAuth, loadConfig, SDK, STORAGE_KEY } from '../dist/auth-service.mjs';

const jwt = (claims) => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'sig'].join('.');
const url = 'https://abcdefghijklmnop.supabase.co';
const publishable = 'sb_publishable_' + 'a1B2c3D4e5F6g7H8';

test('only publishable Supabase configuration is accepted', () => {
  assert.deepEqual(checkConfig({ url, publishableKey: publishable }), { enabled: true, url, publishableKey: publishable });
  assert.equal(checkConfig({ url: url + '/', publishableKey: jwt({ role: 'anon' }) }).enabled, true);
  assert.equal(checkConfig({ url: 'http://127.0.0.1:54321', publishableKey: publishable }).enabled, true, 'local Supabase CLI');
  assert.equal(checkConfig({}).reason, 'missing');
  assert.equal(checkConfig({ url }).reason, 'incomplete');
  assert.equal(checkConfig({ url, publishableKey: 'sb_secret_' + 'x'.repeat(20) }).reason, 'secret-key');
  assert.equal(checkConfig({ url, publishableKey: jwt({ role: 'service_role' }) }).reason, 'secret-key');
  for (const bad of ['http://evil.example', 'javascript:alert(1)', url + '/rest/v1', url + '?x=1', 'https://user:pw@x.supabase.co', 'nonsense'])
    assert.equal(checkConfig({ url: bad, publishableKey: publishable }).enabled, false, bad);
  assert.equal(checkConfig({ url, publishableKey: 'anything' }).reason, 'invalid-key');
});

test('password strength feedback rejects weak, common and email-based passwords', () => {
  assert.equal(passwordStrength('').acceptable, false);
  assert.equal(passwordStrength('short1A').acceptable, false);
  assert.equal(passwordStrength('password123').score, 0);
  assert.equal(passwordStrength('aaaaaaaaaaaa').score, 0);
  assert.equal(passwordStrength('designer2026!Gx', 'designer@example.com').score <= 1, true);
  assert.equal(passwordStrength('Tread-line 42 orange').acceptable, true);
  assert.ok(passwordStrength('correct horse battery staple').score >= 3);
  assert.ok(passwordStrength('abc').hints.some((h) => /8 characters/.test(h)));
});

test('email validation, safe redirects and initials', () => {
  assert.equal(validEmail('designer@studio.co'), true);
  for (const bad of ['', 'a@b', 'no at.com', 'x@y.z', ' @a.co']) assert.equal(validEmail(bad), false, bad);
  const origin = 'https://app.example';
  assert.equal(safeNext('studio.html', origin), 'studio.html');
  assert.equal(safeNext('/studio.html?new', origin), 'studio.html?new');
  for (const bad of ['https://evil.example/studio.html', '//evil.example', 'javascript:alert(1)', '/auth.html', null, 'x'.repeat(300)])
    assert.equal(safeNext(bad, origin), 'studio.html', String(bad).slice(0, 30));
  assert.equal(initials({ user_metadata: { full_name: 'Ada Lovelace King' } }), 'AK');
  assert.equal(initials({ email: 'zoe@example.com' }), 'Z');
  assert.equal(initials(null), '?');
});

test('Supabase errors become actionable messages without internals', () => {
  assert.match(authMessage({ name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 }), /Unable to reach/);
  assert.match(authMessage(new TypeError('Failed to fetch')), /Unable to reach/);
  assert.match(authMessage({ code: 'invalid_credentials', status: 400 }), /incorrect/);
  assert.match(authMessage({ code: 'email_not_confirmed', status: 400 }), /Confirm your email/);
  assert.match(authMessage({ code: 'over_email_send_rate_limit', status: 429 }), /Too many attempts/);
  assert.match(authMessage({ code: 'weak_password', status: 422 }), /stronger password/);
  assert.match(authMessage({ code: 'otp_expired', status: 403 }), /expired/);
  assert.match(authMessage({ message: 'stack trace at db.internal:5432' }), /^Something went wrong/);
  assert.deepEqual(callbackError('https://a.example/auth?error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid'),
    { code: 'otp_expired', message: 'Email link is invalid' });
  assert.equal(callbackError('https://a.example/auth#error=server_error').code, '');
  assert.equal(callbackError('https://a.example/auth?code=abc'), null);
  // Cancelling at Google, with and without a description. Nobody typed anything, so never "check the details".
  for (const query of ['error=access_denied&error_description=', 'error=access_denied&error_description=The+user+denied+your+request'])
    assert.match(authMessage(callbackError('https://a.example/auth?' + query)), /was cancelled/);
  assert.match(authMessage(callbackError('https://a.example/auth?error=server_error&error_description=Unable+to+exchange+external+code')), /^Something went wrong/);
});

// A test double for the SDK. It records calls and replays scripted responses; it is never used by the product.
function fakeSdk(script = {}) {
  const calls = [];
  let listener, options;
  const auth = {
    onAuthStateChange(fn) { listener = fn; return { data: { subscription: { unsubscribe() {} } } }; },
    async getSession() { return script.getSession ?? { data: { session: null }, error: null }; },
    async signInWithPassword(args) { calls.push(['signIn', args]); return script.signIn ?? { data: {}, error: null }; },
    async signUp(args) { calls.push(['signUp', args]); return script.signUp ?? { data: { session: null, user: { id: 'u' } }, error: null }; },
    async signInWithOAuth(args) { calls.push(['oauth', args]); return { data: {}, error: script.oauthError ?? null }; },
    async resetPasswordForEmail(email, opts) { calls.push(['reset', email, opts]); return { data: {}, error: null }; },
    async resend(args) { calls.push(['resend', args]); return { data: {}, error: null }; },
    async updateUser(args) { calls.push(['update', args]); return { data: { user: { id: 'u', email: 'a@b.co' } }, error: null }; },
    // Like supabase-js 2.121: scope 'local' removes the session and emits SIGNED_OUT before the server call.
    async signOut(args) {
      calls.push(['signOut', args]);
      if (args?.scope === 'local') {
        options?.auth?.storage?.removeItem(options.auth.storageKey);
        listener?.('SIGNED_OUT', null);
      }
      if (script.signOutThrows) throw script.signOutThrows;
      return { error: script.signOutError ?? null };
    },
    stopAutoRefresh() { calls.push(['stop']); },
  };
  return { calls, emit: (event, session) => listener(event, session), createClient: (u, k, o) => { options = o; calls.push(['create', u, k, o]); return { auth }; } };
}
const memory = (entries = {}) => {
  const m = new Map(Object.entries(entries));
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), has: (k) => m.has(k) };
};
const place = (href) => {
  const replaced = [];
  return { location: { href, origin: new URL(href).origin }, history: { state: null, replaceState: (s, t, u) => replaced.push(u) }, replaced };
};
const config = { enabled: true, url, publishableKey: publishable };
const session = { user: { id: 'u1', email: 'ada@example.com', email_confirmed_at: '2026-01-01', user_metadata: {} } };

test('missing configuration keeps guest mode and never creates a client', async () => {
  const sdk = fakeSdk();
  const auth = createAuth({ config: { enabled: false, reason: 'missing' }, sdk });
  assert.equal((await auth.start()).status, 'disabled');
  assert.equal(sdk.calls.length, 0);
  assert.deepEqual(await auth.signIn('a@b.co', 'x'), { ok: false, message: 'Sign-in is not available here yet.' });
  assert.equal((await loadConfig(async () => new Response('missing', { status: 404 }))).enabled, false);
  assert.equal((await loadConfig(async () => { throw new TypeError('Failed to fetch'); })).reason, 'unavailable');
  assert.equal((await loadConfig(async () => Response.json({ url, publishableKey: 'sb_secret_' + 'x'.repeat(20) }))).enabled, false);
});

test('sessions are restored with PKCE, persistent storage and a fixed storage key', async () => {
  const sdk = fakeSdk({ getSession: { data: { session }, error: null } });
  const where = place('https://app.example/studio.html');
  const auth = createAuth({ config, sdk, storage: memory(), ...where });
  const s = await auth.start();
  assert.equal(s.status, 'signed-in');
  assert.equal(s.user.email, 'ada@example.com');
  const [, u, k, options] = sdk.calls.find((c) => c[0] === 'create');
  assert.equal(u, url); assert.equal(k, publishable);
  assert.equal(options.auth.flowType, 'pkce');
  assert.equal(options.auth.storageKey, STORAGE_KEY);
  assert.deepEqual(where.replaced, [], 'nothing to clean');
});

test('callback codes and errors are removed from the address bar, and errors are explained', async () => {
  const where = place('https://app.example/auth.html?code=abc&next=studio.html');
  const auth = createAuth({ config, sdk: fakeSdk(), storage: memory(), ...where });
  const s = await auth.start();
  assert.equal(s.status, 'signed-out');
  assert.match(s.message, /could not sign you in on this browser/);
  assert.deepEqual(where.replaced, ['/auth.html?next=studio.html']);
  const failed = place('https://app.example/auth.html?error=access_denied&error_code=otp_expired&error_description=expired');
  const s2 = await createAuth({ config, sdk: fakeSdk(), storage: memory(), ...failed }).start();
  assert.match(s2.message, /expired/);
  assert.deepEqual(failed.replaced, ['/auth.html']);
});

test('a new sign-in clears the earlier message, and a token refresh keeps the current one', async () => {
  // The page returns to Studio only when there is no message left to read.
  for (const href of ['https://app.example/auth.html?code=opened-elsewhere', 'https://app.example/auth.html?error=access_denied&error_code=otp_expired']) {
    const sdk = fakeSdk();
    const auth = createAuth({ config, sdk, storage: memory(), ...place(href) });
    await auth.start();
    assert.notEqual(auth.state.message, ''); assert.equal(auth.state.tone, 'error');
    sdk.emit('SIGNED_IN', session);
    assert.deepEqual([auth.state.status, auth.state.message], ['signed-in', '']);
    await auth.signOut();
    assert.deepEqual([auth.state.message, auth.state.tone], ['You are signed out.', 'success']);
    sdk.emit('SIGNED_IN', session);
    assert.deepEqual([auth.state.status, auth.state.message], ['signed-in', '']);
  }
  const sdk = fakeSdk();
  const auth = createAuth({ config, sdk, storage: memory(), ...place('https://app.example/auth.html') });
  await auth.start();
  sdk.emit('PASSWORD_RECOVERY', session);
  await auth.updatePassword('Tread-line 42 orange');
  sdk.emit('TOKEN_REFRESHED', session);
  assert.deepEqual([auth.state.status, auth.state.message, auth.state.tone], ['signed-in', 'Password updated.', 'success']);
});

test('an expired link or a cancelled sign-in never hides a session that is still active', async () => {
  for (const [query, message] of [['error=access_denied&error_code=otp_expired', /expired/], ['error=access_denied', /was cancelled/]]) {
    const where = place('https://app.example/auth.html?' + query);
    const s = await createAuth({ config, sdk: fakeSdk({ getSession: { data: { session }, error: null } }), storage: memory(), ...where }).start();
    assert.equal(s.status, 'signed-in'); assert.equal(s.user.email, 'ada@example.com');
    assert.match(s.message, message); assert.equal(s.tone, 'error');
    assert.deepEqual(where.replaced, ['/auth.html']);
  }
});

test('expired sessions, password recovery and sign-up verification change state honestly', async () => {
  const sdk = fakeSdk({ getSession: { data: { session }, error: null } });
  const auth = createAuth({ config, sdk, storage: memory(), ...place('https://app.example/studio.html') });
  await auth.start();
  sdk.emit('SIGNED_OUT', null);
  assert.equal(auth.state.status, 'signed-out');
  assert.match(auth.state.message, /session has ended/);
  sdk.emit('PASSWORD_RECOVERY', session);
  assert.equal(auth.state.status, 'recovery');
  const up = await auth.signUp('new@example.com', 'Tread-line 42 orange', 'https://app.example/auth.html');
  assert.deepEqual(up, { ok: true, verify: true });
  assert.deepEqual(sdk.calls.find((c) => c[0] === 'signUp')[1].options, { emailRedirectTo: 'https://app.example/auth.html' });
});

test('sign-in errors are mapped, unconfirmed emails ask for verification, nothing fakes success', async () => {
  const wrong = fakeSdk({ signIn: { data: {}, error: { code: 'invalid_credentials', status: 400, message: 'Invalid login credentials' } } });
  const a = createAuth({ config, sdk: wrong, storage: memory(), ...place('https://app.example/auth.html') });
  await a.start();
  const r = await a.signIn('ada@example.com', 'nope');
  assert.equal(r.ok, false); assert.match(r.message, /incorrect/);
  assert.equal(a.state.status, 'signed-out', 'no session without Supabase saying so');
  const unconfirmed = fakeSdk({ signIn: { data: {}, error: { code: 'email_not_confirmed', status: 400 } } });
  const b = createAuth({ config, sdk: unconfirmed, storage: memory(), ...place('https://app.example/auth.html') });
  await b.start();
  assert.equal((await b.signIn('ada@example.com', 'x')).verify, true);
  const offline = fakeSdk({ oauthError: { name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' } });
  const c = createAuth({ config, sdk: offline, storage: memory(), ...place('https://app.example/auth.html') });
  await c.start();
  const g = await c.google('https://app.example/auth.html');
  assert.equal(g.ok, false); assert.match(g.message, /Unable to reach/);
  assert.deepEqual(offline.calls.find((x) => x[0] === 'oauth')[1], { provider: 'google', options: { redirectTo: 'https://app.example/auth.html' } });
});

test('sign-out clears this device even when Supabase cannot be reached', async () => {
  const storage = memory({ [STORAGE_KEY]: '{"access_token":"t"}', [STORAGE_KEY + '-code-verifier']: 'v', 'sketchforge-drafts': 'kept' });
  const sdk = fakeSdk({ getSession: { data: { session }, error: null }, signOutError: { name: 'AuthRetryableFetchError', status: 0 } });
  const auth = createAuth({ config, sdk, storage, ...place('https://app.example/studio.html') });
  await auth.start();
  const r = await auth.signOut();
  assert.deepEqual(r, { ok: true, partial: true });
  assert.equal(auth.state.status, 'signed-out');
  assert.match(auth.state.message, /Signed out on this device/);
  assert.equal(storage.has(STORAGE_KEY), false); assert.equal(storage.has(STORAGE_KEY + '-code-verifier'), false);
  assert.equal(storage.getItem('sketchforge-drafts'), 'kept', 'local projects are untouched');
  assert.deepEqual(sdk.calls.find((c) => c[0] === 'signOut')[1], { scope: 'local' });
});

test('sign-out reaches listeners as one transition that carries its message', async () => {
  for (const [script, message] of [[{}, /You are signed out/], [{ signOutError: { status: 0 } }, /Signed out on this device/],
    [{ signOutThrows: new Error('storage unavailable') }, /Signed out on this device/]]) {
    const sdk = fakeSdk({ getSession: { data: { session }, error: null }, ...script });
    const storage = memory({ [STORAGE_KEY]: '{}' });
    const auth = createAuth({ config, sdk, storage, ...place('https://app.example/studio.html') });
    await auth.start();
    const seen = [];
    auth.subscribe((s) => seen.push([s.status, s.message]));
    assert.equal((await auth.signOut()).ok, true);
    assert.deepEqual(seen.map(([status]) => status), ['signed-in', 'signed-out'], 'no intermediate signed-out state');
    assert.match(seen[1][1], message);
    assert.equal(storage.has(STORAGE_KEY), false);
  }
});

test('the Worker serves only publishable auth config and adds only that origin to the CSP', async () => {
  const get = (env) => worker.fetch(new Request('https://preview.example/api/auth/config'), env);
  const off = await get({});
  assert.deepEqual(await off.json(), { enabled: false, reason: 'missing' });
  const baseline = off.headers.get('Content-Security-Policy');
  assert.match(baseline, /connect-src 'self' blob:;/);
  const on = await get({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: publishable });
  assert.deepEqual(await on.json(), { url, publishableKey: publishable });
  assert.equal(on.headers.get('Content-Security-Policy'), baseline.replace("connect-src 'self' blob:", "connect-src 'self' blob: " + url));
  for (const key of ['sb_secret_' + 'y'.repeat(24), jwt({ role: 'service_role' })]) {
    const res = await get({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key });
    const body = await res.text();
    assert.deepEqual(JSON.parse(body), { enabled: false, reason: 'misconfigured' });
    assert.ok(!body.includes(key.slice(0, 12)), 'secret never echoed');
    assert.equal(res.headers.get('Content-Security-Policy'), baseline);
  }
  assert.equal((await worker.fetch(new Request('https://preview.example/api/auth/config', { method: 'POST' }), {})).status, 405);
  const page = await worker.fetch(new Request('https://preview.example/studio.html'),
    { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: publishable, ASSETS: { fetch: () => new Response('<!doctype html>') } });
  const csp = page.headers.get('Content-Security-Policy');
  assert.match(csp, /script-src 'self' https:\/\/challenges\.cloudflare\.com;/, 'Turnstile and script policy unchanged');
  assert.match(csp, /form-action 'none'/); assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /unsafe-(inline|eval)|\*/);
});

test('the vendored supabase-js bundle matches its pinned integrity hash', () => {
  const bytes = readFileSync(new URL('../dist/vendor/supabase-js-2.121.0.js', import.meta.url));
  assert.equal('sha384-' + createHash('sha384').update(bytes).digest('base64'), SDK.integrity);
  assert.match(readFileSync(new URL('../dist/vendor/supabase-js-LICENSE.txt', import.meta.url), 'utf8'), /MIT License/);
  assert.match(readFileSync(new URL('../.gitattributes', import.meta.url), 'utf8'), /dist\/vendor\/\*\* -text/);
});

test('auth pages keep passwords out of URLs and scripts out of markup', () => {
  const auth = readFileSync(new URL('../dist/auth.html', import.meta.url), 'utf8');
  const studio = readFileSync(new URL('../dist/studio.html', import.meta.url), 'utf8');
  for (const html of [auth, studio]) assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts');
  assert.doesNotMatch(auth, /<input[^>]*\bname=/, 'unnamed inputs are never submitted, even without JavaScript');
  for (const form of auth.match(/<form[^>]*>/g)) assert.match(form, /method="post"/);
  assert.match(auth, /autocomplete="current-password"/);
  assert.match(auth, /autocomplete="new-password"/);
  assert.match(studio, /id="sign-in"[^>]*hidden/); assert.match(studio, /id="account"[^>]*hidden/);
  assert.match(studio, /<script type="module" src="account-menu\.mjs"><\/script>/);
  const service = readFileSync(new URL('../dist/auth-service.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(service, /service_role|sb_secret_|password.*(localStorage|sessionStorage)\.setItem/);
});
