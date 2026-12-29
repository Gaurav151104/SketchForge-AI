import { ownerCheck } from './owner-check.mjs';
import { checkConfig } from './dist/auth-rules.mjs';
const model = '@cf/black-forest-labs/flux-2-klein-4b';
const reply = (message, status, headers = {}) =>
  new Response(message, { status, headers: {'Cache-Control':'no-store', ...headers} });
// The headers vercel.json sets for the demo, so the Studio gets them here too.
const security = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self' blob:; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'X-Robots-Tag': 'noindex, nofollow'
};
// Optional Supabase Auth: publishable values only. checkConfig refuses secret and service-role keys.
const authConfig = env => checkConfig({url: env?.SUPABASE_URL, publishableKey: env?.SUPABASE_PUBLISHABLE_KEY});
// The CSP is unchanged unless Supabase is configured; then only that exact origin is added to connect-src.
const policy = env => {
  const auth = authConfig(env);
  const csp = security['Content-Security-Policy'];
  return auth.enabled ? csp.replace("connect-src 'self' blob:", "connect-src 'self' blob: " + auth.url) : csp;
};
const secure = (response, env) => {
  const copy = new Response(response.body, response);
  for (const [name, value] of Object.entries(security)) copy.headers.set(name, value);
  copy.headers.set('Content-Security-Policy', policy(env));
  return copy;
};
// Takes the same time whatever the given key is, so it cannot be guessed byte by byte.
const same = (given, expected) => {
  const a = new TextEncoder().encode(given), b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i];
  return diff === 0;
};
const number = (value, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
};
// Free-tier defaults. Override them with Worker variables.
export const limitsOf = env => ({
  perMinute: number(env.LIMIT_PER_MINUTE, 2),
  perDay: number(env.LIMIT_PER_DAY, 8),
  globalDay: number(env.LIMIT_GLOBAL_DAY, 60),
  ownerDay: number(env.LIMIT_OWNER_DAY, 60)
});
const isPublic = env => env.PUBLIC_AI === 'on';
const keyed = env => Boolean(env.PREVIEW_KEY && env.PREVIEW_KEY.length >= 24);
const turnstile = env => Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET);
const siteverify = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

// Cloudflare Turnstile (free): each token is single use, issued for this hostname and the render action.
async function human(request, env, url) {
  const token = request.headers.get('X-Turnstile') || '';
  if (!token || token.length > 2048) return reply('Complete the bot check, then try again.',403);
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) form.append('remoteip', ip);
  let result;
  try {
    const res = await fetch(siteverify, {method:'POST', body:form, signal:AbortSignal.timeout(10000)});
    result = await res.json();
  } catch { return reply('The bot check is unavailable. Try again shortly.',503); }
  if (!result?.success || result.hostname !== url.hostname || result.action !== 'render')
    return reply('The bot check failed. Reload the page and try again.',403);
  return null;
}

// Network addresses are never stored: only a hash that changes every day.
async function clientOf(request, env, day) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const bytes = new TextEncoder().encode([ip, day, env.LIMIT_SALT || env.PREVIEW_KEY || ''].join('|'));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const check = ownerCheck(url, env);
    if (check) return secure(check, env);
    if (!url.pathname.startsWith('/api/'))
      return secure(env.ASSETS ? await env.ASSETS.fetch(request) : reply('Missing route',404), env);
    if (url.pathname === '/api/auth/config') {
      if (request.method !== 'GET') return secure(reply('GET only',405), env);
      const auth = authConfig(env);
      return secure(Response.json(auth.enabled ? {url: auth.url, publishableKey: auth.publishableKey} :
        {enabled: false, reason: auth.reason === 'missing' ? 'missing' : 'misconfigured'},
        {headers:{'Cache-Control':'no-store'}}), env);
    }
    if (url.pathname === '/api/limits') {
      if (request.method !== 'GET') return secure(reply('GET only',405), env);
      const {perMinute, perDay} = limitsOf(env);
      return secure(Response.json({access: isPublic(env) ? 'public' : 'key', perMinute, perDay,
        turnstile: turnstile(env) ? env.TURNSTILE_SITE_KEY : null},
        {headers:{'Cache-Control':'no-store'}}), env);
    }
    return secure(await render(request, env, url), env);
  }
};

async function render(request, env, url) {
  if (url.pathname !== '/api/render') return reply('Missing route',404);
  if (request.method !== 'POST') return reply('POST only',405);
  if (!env.AI || (!keyed(env) && !isPublic(env))) return reply('Cloud preview is locked.',503);
  const auth = request.headers.get('Authorization');
  const owner = keyed(env) && auth !== null && same(auth, 'Bearer ' + env.PREVIEW_KEY);
  if (request.headers.get('Origin') !== url.origin) return reply('Check your preview key.',403);
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin') return reply('Check your preview key.',403);
  if (!owner && (auth !== null || !isPublic(env))) return reply('Check your preview key.',403);
  if (!env.LIMITER) return reply('Cloud preview is locked.',503);
  // Public use also needs the bot check, so it fails closed without Turnstile.
  if (!owner && !turnstile(env)) return reply('Cloud preview is locked.',503);
  if (request.headers.get('Content-Type') !== 'image/png') return reply('PNG required.',415);
  const size = Number(request.headers.get('Content-Length'));
  if (!Number.isInteger(size) || size < 33 || size > 5000000) return reply('Invalid upload size.',413);
  const brief = request.headers.get('X-Brief') || '';
  if (brief.length > 4000) return reply('Use 1–1000 characters.',400);
  let prompt;
  try { prompt = decodeURIComponent(brief).trim(); }
  catch { return reply('Invalid prompt.',400); }
  if (!prompt || prompt.length > 1000) return reply('Use 1–1000 characters.',400);
  const image = await request.arrayBuffer();
  if (image.byteLength !== size) return reply('Incomplete upload.',400);
  const v = new DataView(image);
  if (v.getUint32(0)!==0x89504e47 || v.getUint32(4)!==0x0d0a1a0a ||
      v.getUint32(12)!==0x49484452 || v.getUint32(16)!==1200 || v.getUint32(20)!==800)
    return reply('Expected a 1200 × 800 PNG.',400);

  // Only a valid upload counts towards the limits. The owner can test the public limits
  // without spending quota: X-Limit-Test: public counts as a public client, X-Dry-Run skips the model.
  const asPublic = owner && request.headers.get('X-Limit-Test') === 'public';
  const dry = owner && request.headers.get('X-Dry-Run') === '1';
  // Visitors always pass the bot check before a render counts. The owner's public test runs it
  // when a token is sent, so it can be verified live.
  if (!owner || (asPublic && request.headers.has('X-Turnstile'))) {
    if (!turnstile(env)) return reply('Cloud preview is locked.',503);
    const refused = await human(request, env, url);
    if (refused) return refused;
  }
  let ticket = null, limiter = null;
  if (env.LIMITER) {
    const day = new Date().toISOString().slice(0, 10);
    const client = await clientOf(request, env, day) + (asPublic ? ':test' : '');
    limiter = env.LIMITER.get(env.LIMITER.idFromName('global'));
    const res = await limiter.fetch('https://limiter/reserve', {method:'POST',
      body: JSON.stringify({client, owner: owner && !asPublic, limits: limitsOf(env)})});
    ticket = await res.json();
    if (!ticket.ok) return reply(ticket.message, 429, {'Retry-After': String(ticket.retry)});
  }
  const usage = ticket ? {'X-Usage-Remaining': String(ticket.remaining)} : {};
  const release = () => limiter?.fetch('https://limiter/release',
    {method:'POST', body: JSON.stringify({client: ticket.client})});
  if (dry) { await release(); return reply(null, 204, usage); }

  const form = new FormData();
  form.append('input_image_0',new Blob([image],{type:'image/png'}),'canvas.png');
  form.append('prompt',prompt + ' Preserve framing, viewpoint and proportions. No added tags or branding.');
  form.append('width','1152');
  form.append('height','768');
  const data = new Response(form);
  try {
    const output = await env.AI.run(model,{multipart:{
      body:data.body, contentType:data.headers.get('content-type')
    }});
    if (!output?.image) throw Error();
    const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(output.image) :
      Uint8Array.from(atob(output.image),c=>c.charCodeAt(0));
    return new Response(bytes,{headers:{'Content-Type':bytes[0]===137?'image/png':'image/jpeg',
      'Cache-Control':'no-store', ...usage}});
  } catch {
    return reply('Cloud generation unavailable. Check the free quota and model access.',502);
  } finally {
    await release();
  }
}

const hours = ms => Math.max(1, Math.ceil(ms / 3600000));

// One instance counts every render, so the limits are exact rather than per data centre.
export class Limiter {
  constructor(state, env, now = () => Date.now()) {
    this.sql = state.storage.sql;
    this.now = now;
    this.busy = new Map();
    this.sql.exec('CREATE TABLE IF NOT EXISTS hits (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL)');
  }
  count(bucket) {
    return this.sql.exec('SELECT n FROM hits WHERE bucket = ?', bucket).toArray()[0]?.n ?? 0;
  }
  add(bucket, expires) {
    this.sql.exec('INSERT INTO hits (bucket, n, expires) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET n = n + 1',
      bucket, expires);
  }
  reserve({client, owner, limits}) {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const minute = Math.floor(now / 60000);
    const midnight = Date.parse(day + 'T00:00:00Z') + 86400000;
    const toMidnight = Math.ceil((midnight - now) / 1000);
    this.sql.exec('DELETE FROM hits WHERE expires < ?', now);
    for (const [id, until] of this.busy) if (until < now) this.busy.delete(id);
    const refuse = (message, retry) => ({ok:false, message, retry});
    // Include reservations from before deployment, even when access mode changes.
    const used = this.count('g:' + day) + this.count('o:' + day);
    if (used >= limits.globalDay)
      return refuse("The free preview has used today's renders. Try again in " + hours(midnight - now) + " h.", toMidnight);
    const buckets = owner ? [['o:' + day, limits.ownerDay, midnight]] : [
      ['m:' + client + ':' + minute, limits.perMinute, (minute + 1) * 60000],
      ['d:' + client + ':' + day, limits.perDay, midnight],
      ['g:' + day, limits.globalDay, midnight]
    ];
    if (!owner && this.busy.has(client)) return refuse('One render at a time. Wait for the current one to finish.', 30);
    for (const [bucket, max, expires] of buckets) {
      if (this.count(bucket) < max) continue;
      if (bucket.startsWith('m:')) return refuse('Too many renders. Try again in a minute.', Math.ceil((expires - now) / 1000));
      if (bucket.startsWith('d:')) return refuse('Daily limit of ' + max + ' renders reached. Try again in ' + hours(midnight - now) + ' h.', toMidnight);
      return refuse('The free preview has used today\'s renders. Try again in ' + hours(midnight - now) + ' h.', toMidnight);
    }
    for (const [bucket, , expires] of buckets) this.add(bucket, expires);
    if (!owner) this.busy.set(client, now + 180000);
    const [bucket, max] = owner ? buckets[0] : buckets[1];
    return {ok:true, client, remaining: Math.max(0, Math.min(max - this.count(bucket), limits.globalDay - used - 1))};
  }
  async fetch(request) {
    const body = await request.json();
    const path = new URL(request.url).pathname;
    if (path === '/reserve') return Response.json(this.reserve(body));
    if (path === '/release') { this.busy.delete(body.client); return Response.json({ok:true}); }
    return new Response('Missing route', {status:404});
  }
}
