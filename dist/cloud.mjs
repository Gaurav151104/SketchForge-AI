import { png } from './exchange.mjs';
import { blendEdges, composite } from './selection.mjs';

export function mergeCloud(base, candidate, mask, radius) {
  const data = mask ? composite(base, blendEdges(base, candidate, mask), mask, radius) : candidate.data.slice();
  if (!data.some((v,i)=>v!==base.data[i])) throw Error('No pixels changed.');
  return data;
}

export async function renderCloud(base, mask, radius, brief, signal) {
  const access = await fetch('/api/limits',{signal, cache:'no-store', credentials:'omit'})
    .then(r => r.ok ? r.json() : {access:'key'}, () => ({access:'key'}));
  const headers = {'X-Brief':encodeURIComponent(brief)};
  if (access.access !== 'public') {
    const key = window.prompt('Private Cloudflare preview key');
    if (!key) throw Error('Upload cancelled.');
    headers.Authorization = 'Bearer ' + key.trim();
  }
  const response = await fetch('/api/render',{
    method:'POST', signal, redirect:'error', credentials:'omit', headers, body:await png(base)
  });
  if (!response.ok) throw Error(response.status===403 ? 'Check your preview key.' :
    response.status===429 ? await response.text() :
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
