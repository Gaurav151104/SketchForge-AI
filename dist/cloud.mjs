import { png } from './exchange.mjs';
import { blendEdges, composite } from './selection.mjs';

export function mergeCloud(base, candidate, mask, radius) {
  const data = mask ? composite(base, blendEdges(base, candidate, mask), mask, radius) : candidate.data.slice();
  if (!data.some((v,i)=>v!==base.data[i])) throw Error('No pixels changed.');
  return data;
}

let script;
const loadTurnstile = () => script ??= new Promise((resolve, reject) => {
  const tag = document.createElement('script');
  tag.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  tag.onload = () => window.turnstile ? resolve(window.turnstile) : reject(Error('Bot check unavailable.'));
  tag.onerror = () => { script = null; reject(Error('The bot check could not load. Check your connection.')); };
  document.head.append(tag);
});

// Cloudflare Turnstile shows nothing for most people and asks for a click only when unsure.
export async function humanToken(sitekey, signal) {
  const turnstile = await loadTurnstile();
  const start = document.querySelector('#gen-start');
  const box = document.createElement('div');
  box.className = 'gen-turnstile';
  (start?.parentElement ?? document.body).insertBefore(box, start);
  let id;
  try {
    return await new Promise((resolve, reject) => {
      const fail = message => () => reject(Error(message));
      signal?.addEventListener('abort', fail('Stopped. Canvas unchanged.'), {once:true});
      setTimeout(fail('The bot check timed out. Try again.'), 120000);
      id = turnstile.render(box, { sitekey, action:'render', appearance:'interaction-only',
        callback: resolve, 'error-callback': fail('The bot check failed. Reload the page and try again.'),
        'expired-callback': fail('The bot check expired. Try again.'),
        'timeout-callback': fail('The bot check timed out. Try again.') });
    });
  } finally {
    if (id !== undefined) turnstile.remove(id);
    box.remove();
  }
}

export async function renderCloud(base, mask, radius, brief, signal) {
  const access = await fetch('/api/limits',{signal, cache:'no-store', credentials:'omit'})
    .then(r => r.ok ? r.json() : null);
  if (!['key', 'public'].includes(access?.access))
    throw Error('Unable to check cloud access. Please try again.');
  const headers = {'X-Brief':encodeURIComponent(brief)};
  if (access.access === 'public') {
    if (!access.turnstile) throw Error('Cloud preview is locked.');
    headers['X-Turnstile'] = await humanToken(access.turnstile, signal);
  } else {
    const key = window.prompt('Private Cloudflare preview key');
    if (!key) throw Error('Upload cancelled.');
    headers.Authorization = 'Bearer ' + key.trim();
  }
  const response = await fetch('/api/render',{
    method:'POST', signal, redirect:'error', credentials:'omit', headers, body:await png(base)
  });
  if (!response.ok) throw Error(response.status===403 && access.access!=='public' ? 'Check your preview key.' :
    response.status===403 || response.status===429 ? await response.text() :
    'Cloud preview unavailable (' + response.status + '). Check setup or free quota.');
  if (!/^image\/(jpeg|png)$/.test(response.headers.get('Content-Type')))
    throw Error('Cloud preview needs the SketchForge Worker.');
  const bitmap = await createImageBitmap(await response.blob());
  try {
    if (bitmap.width*base.height !== bitmap.height*base.width)
      throw Error('Cloud result changed aspect ratio. Canvas unchanged.');
    const canvas = document.createElement('canvas');
    canvas.width = base.width;
    canvas.height = base.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0,base.width,base.height);
    return mergeCloud(base,ctx.getImageData(0,0,base.width,base.height),mask,radius);
  } finally { bitmap.close(); }
}
