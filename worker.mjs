const model = '@cf/black-forest-labs/flux-2-klein-4b';
const reply = (message, status) => new Response(message, { status, headers: {'Cache-Control':'no-store'} });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/render') return reply('Missing route',404);
    if (request.method !== 'POST') return reply('POST only',405);
    if (!env.AI || !env.PREVIEW_KEY || env.PREVIEW_KEY.length < 24)
      return reply('Cloud preview is locked.',503);
    if (request.headers.get('Origin') !== url.origin ||
        request.headers.get('Authorization') !== 'Bearer ' + env.PREVIEW_KEY)
      return reply('Check your preview key.',403);
    if (request.headers.get('Content-Type') !== 'image/png') return reply('PNG required.',415);
    const size = Number(request.headers.get('Content-Length'));
    if (!Number.isInteger(size) || size < 33 || size > 5000000) return reply('Invalid upload size.',413);
    let prompt;
    try { prompt = decodeURIComponent(request.headers.get('X-Brief') || '').trim(); }
    catch { return reply('Invalid prompt.',400); }
    if (!prompt || prompt.length > 1000) return reply('Use 1–1000 characters.',400);
    const image = await request.arrayBuffer();
    if (image.byteLength !== size) return reply('Incomplete upload.',400);
    const v = new DataView(image);
    if (v.getUint32(0)!==0x89504e47 || v.getUint32(4)!==0x0d0a1a0a ||
        v.getUint32(12)!==0x49484452 || v.getUint32(16)!==1200 || v.getUint32(20)!==800)
      return reply('Expected a 1200 × 800 PNG.',400);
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
        'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    } catch {
      return reply('Cloud generation unavailable. Check the free quota and model access.',502);
    }
  }
};
