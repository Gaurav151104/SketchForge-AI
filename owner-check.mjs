// Temporary owner-only Turnstile check. Served only while OWNER_CHECK is "on" (set at deploy time
// with --var OWNER_CHECK:on); redeploy without it to remove the page. Uses the real widget and
// the owner's public dry run, so no render is made and PUBLIC_AI stays off.
const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Turnstile check — SketchForge AI</title>
    <link rel="icon" href="/assets/mark.svg">
    <link rel="stylesheet" href="/base.css">
    <link rel="stylesheet" href="/policies.css">
    <script type="module" src="/owner/turnstile-check.mjs"></script>
  </head>
  <body>
    <main>
      <h1>Turnstile check</h1>
      <p>Owner only and temporary. Complete the check, enter the preview key and choose Verify. The Worker sends the token to Cloudflare exactly as it would for a public render, then stops before the model. Nothing is generated.</p>
      <div id="widget"></div>
      <p><label>Preview key<br><input id="key" name="sf-preview-key" type="password" autocomplete="new-password" spellcheck="false" size="40"></label></p>
      <p id="print"></p>
      <p><button id="verify" class="pill dark" disabled>Verify</button></p>
      <p id="status" role="status">Loading the check…</p>
      <ol id="results"></ol>
    </main>
  </body>
</html>`;

const script = `const $ = id => document.getElementById(id);
const say = text => { $('status').textContent = text; };
const print = async key => {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  return Array.from(hash.slice(0, 4), b => b.toString(16).padStart(2, '0')).join('');
};
// Pasted keys sometimes carry quotes, a byte order mark or zero-width spaces.
const clean = value => value.replace(/[\\u200B-\\u200D\\uFEFF]/g, '').trim().replace(/^['\"]+|['\"]+$/g, '');
const add = text => { const li = document.createElement('li'); li.textContent = text; $('results').append(li); };
let token = null, widget;
const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 800 });
const ctx = canvas.getContext('2d');
ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1200, 800);
const png = new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
const send = async (key, value) => {
  const res = await fetch('/api/render', { method: 'POST', credentials: 'omit', body: await png, headers: {
    Authorization: 'Bearer ' + key, 'X-Limit-Test': 'public', 'X-Dry-Run': '1',
    'X-Turnstile': value, 'X-Brief': 'turnstile check' } });
  return { status: res.status, text: res.status === 204 ? '' : await res.text() };
};
const limits = await (await fetch('/api/limits', { cache: 'no-store' })).json();
if (!limits.turnstile) say('Turnstile is not configured on this Worker.');
else {
  const tag = document.createElement('script');
  tag.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  tag.onerror = () => say('The Turnstile script could not load.');
  tag.onload = () => {
    widget = turnstile.render($('widget'), { sitekey: limits.turnstile, action: 'render', appearance: 'always',
      callback: t => { token = t; $('verify').disabled = false; say('Check complete. Enter the key and choose Verify.'); },
      'expired-callback': () => { token = null; $('verify').disabled = true; say('The check expired. Complete it again.'); },
      'error-callback': code => { say('Turnstile error ' + code + '. Reload and try again.'); } });
    say('Complete the check.');
  };
  document.head.append(tag);
}
$('verify').addEventListener('click', async () => {
  const key = clean($('key').value);
  if (!key) return say('Enter the preview key first.');
  if (!token) return say('Complete the check first.');
  $('verify').disabled = true;
  say('Verifying…');
  $('print').textContent = 'Key entered: ' + key.length + ' characters, fingerprint ' + await print(key) + '.';
  const used = token;
  token = null;
  try {
    const first = await send(key, used);
    if (first.status === 204) add('Pass: Cloudflare accepted the token for this site and the render action (204).');
    else if (/preview key/.test(first.text)) add('Fail: the Worker did not accept this preview key (403). Compare the fingerprint above with the expected one. Turnstile was not checked.');
    else add('Fail: ' + first.status + ' ' + first.text);
    if (first.status === 204) {
      const again = await send(key, used);
      add(again.status === 403 && /bot check/.test(again.text) ? 'Pass: Cloudflare refused the same token when reused (403).' : 'Unexpected on reuse: ' + again.status + ' ' + again.text);
    }
    say(first.status === 204 ? 'Done. You can close this page.' : 'Done with errors. See below.');
  } catch (e) {
    say('Request failed: ' + e.message);
  } finally {
    $('key').value = '';
    if (widget !== undefined) turnstile.reset(widget);
  }
});
`;

export function ownerCheck(url, env) {
  if (env.OWNER_CHECK !== 'on') return null;
  const headers = { 'Cache-Control': 'no-store' };
  if (url.pathname === '/owner/turnstile-check')
    return new Response(page, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
  if (url.pathname === '/owner/turnstile-check.mjs')
    return new Response(script, { headers: { ...headers, 'Content-Type': 'text/javascript; charset=utf-8' } });
  return null;
}
